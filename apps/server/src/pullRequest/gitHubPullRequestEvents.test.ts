import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/unstable/http";
import * as GitHubPullRequestEvents from "./gitHubPullRequestEvents.ts";
import {
  GitHubApi,
  GitHubApiNotFoundError,
  GitHubApiResponseError,
  PinnedGitHubCredential,
} from "../sourceControl/GitHubApi.ts";
import { ServerSettingsService } from "../serverSettings.ts";

const target = { cwd: "/checkout", host: "github.com", repository: "pingdotgg/t3code", number: 15 };
const sse = (...frames: ReadonlyArray<readonly [string, string]>) =>
  frames.map(([event, data]) => `event: ${event}\ndata: ${data}\n\n`).join("");

function fakeRest(
  subscribe: (
    count: number,
  ) => Effect.Effect<string, GitHubApiResponseError | GitHubApiNotFoundError>,
) {
  const posts: Array<unknown> = [];
  const deletes: Array<string> = [];
  const credentials: Array<string> = [];
  const rest = GitHubApi.of({
    graphql: () => Effect.die("unexpected GraphQL"),
    rest: (input) =>
      Effect.gen(function* () {
        const pinned = yield* PinnedGitHubCredential;
        assert.equal(pinned?.credentialFingerprint, "existing");
        assert.equal(
          (yield* Effect.serviceOption(FetchHttpClient.RequestInit)).pipe(
            Option.map((init) => init.redirect),
            Option.getOrUndefined,
          ),
          "error",
        );
        assert.equal(input.host, "github.com");
        if (input.method === "DELETE") {
          deletes.push(input.path);
          return { status: 204, headers: {}, body: "", truncated: false, invalidUtf8: false };
        }
        assert.equal(input.method, "POST");
        assert.equal(input.path, "event-subscriptions");
        posts.push(input.body);
        const body = yield* subscribe(posts.length);
        return { status: 201, headers: {}, body, truncated: false, invalidUtf8: false };
      }),
    credential: (host) =>
      Effect.sync(() => {
        credentials.push(host);
        return { token: Redacted.make("token"), fingerprint: "existing" };
      }),
  });
  return { rest, posts, deletes, credentials };
}

const eventsOf = (
  rest: GitHubApi["Service"],
  httpClient: HttpClient.HttpClient,
  enabled = () => true,
) =>
  GitHubPullRequestEvents.make.pipe(
    Effect.provideService(GitHubApi, rest),
    Effect.provideService(HttpClient.HttpClient, httpClient),
    Effect.provide(
      Layer.mock(ServerSettingsService)({
        getSettings: Effect.sync(() => ({
          ...DEFAULT_SERVER_SETTINGS,
          sourceControlProviders: {
            ...DEFAULT_SERVER_SETTINGS.sourceControlProviders,
            github: enabled(),
          },
        })),
      }),
    ),
    Effect.map(
      (feed) => (input: typeof target) =>
        Stream.unwrap(
          feed(input).pipe(
            Effect.map((result) => result?.changes ?? Stream.empty),
            Effect.orElseSucceed(() => Stream.empty),
          ),
        ),
    ),
  );

const subscription = (id: number) =>
  Effect.succeed(
    `{"id":${id},"events_url":"https://api.github.com/event-subscriptions/${id}/events"}`,
  );

it.effect(
  "follows a pull request across reconnects and renewals using only the existing account",
  () =>
    Effect.gen(function* () {
      const { rest, posts, deletes } = fakeRest(subscription);
      const connections: Array<string> = [];
      const answers = [
        () =>
          new Response(
            sse(
              ["com.github.pull_request.head.changed.v1", "{}"],
              ["github.stream.end", '{"outcome":"reconnect","reason":"shutdown"}'],
            ),
          ),
        () =>
          new Response(
            sse(["github.stream.end", '{"outcome":"subscription_ended","reason":"expired"}']),
          ),
        () => new Response(": heartbeat\n\n"),
      ];
      const httpClient = HttpClient.make((request) =>
        Effect.sync(() => {
          connections.push(`${request.url} ${request.headers.authorization}`);
          return HttpClientResponse.fromWeb(request, answers[connections.length - 1]!());
        }),
      );

      const events = yield* eventsOf(rest, httpClient);
      const fiber = yield* events(target).pipe(Stream.take(4), Stream.runCount, Effect.forkChild);
      yield* TestClock.adjust("5 minutes");
      // An open per connection plus the head change.
      assert.equal(yield* Fiber.join(fiber), 4);

      assert.deepEqual(connections, [
        "https://api.github.com/event-subscriptions/1/events Bearer token",
        "https://api.github.com/event-subscriptions/1/events Bearer token",
        "https://api.github.com/event-subscriptions/2/events Bearer token",
      ]);
      assert.deepEqual(posts[0], {
        resource_url: "https://github.com/pingdotgg/t3code/pull/15",
        event_types: [
          "com.github.pull_request.review.submitted.v1",
          "com.github.pull_request.head.changed.v1",
          "com.github.pull_request.state.changed.v1",
          "com.github.pull_request.merge_conflict.v1",
          "com.github.pull_request.check_suite.status.changed.v1",
        ],
      });
      assert.deepEqual(deletes, ["event-subscriptions/1", "event-subscriptions/2"]);
    }),
);

it.effect("gives up on a silent stream and deletes its subscription", () =>
  Effect.gen(function* () {
    const { rest, posts, deletes } = fakeRest(subscription);
    let connections = 0;
    // Answers, then never sends a byte, not even a keep-alive.
    const httpClient = HttpClient.make((request) =>
      Effect.sync(() => {
        connections += 1;
        return HttpClientResponse.fromWeb(request, new Response(new ReadableStream()));
      }),
    );
    const events = yield* eventsOf(rest, httpClient);
    const fiber = yield* events(target).pipe(Stream.runCount, Effect.forkChild);
    yield* TestClock.adjust("15 minutes");

    assert.equal(yield* Fiber.join(fiber), 7, "one catch-up read per connection");
    assert.equal(connections, 7);
    assert.equal(posts.length, 1);
    assert.deepEqual(deletes, ["event-subscriptions/1"]);
  }),
);

it.effect(
  "never looks up a token for disabled hosting, malformed repository names or enterprise hosts",
  () =>
    Effect.gen(function* () {
      const { rest, posts, credentials } = fakeRest(subscription);
      let enabled = false;
      const events = yield* eventsOf(
        rest,
        HttpClient.make(() => Effect.die("unexpected stream")),
        () => enabled,
      );
      yield* Stream.runDrain(events(target));
      enabled = true;
      yield* Stream.runDrain(events({ ...target, host: "ghe.example.com" }));
      yield* Stream.runDrain(events({ ...target, repository: "bad/owner/repo" }));
      assert.deepEqual(credentials, []);
      assert.deepEqual(posts, []);
    }),
);

it.effect(
  "rejects untrusted stream origins before sending credentials and still releases the subscription",
  () =>
    Effect.gen(function* () {
      const { rest, deletes } = fakeRest(() =>
        Effect.succeed('{"id":1,"events_url":"https://api.github.com.attacker.test/events"}'),
      );
      const events = yield* eventsOf(
        rest,
        HttpClient.make(() => Effect.die("unexpected stream")),
      );
      assert.equal(yield* Stream.runCount(events(target)), 0);
      assert.deepEqual(deletes, ["event-subscriptions/1"]);
    }),
);

it.effect(
  "a refusal pauses just the account, leaves no fallback token and retries after expiry",
  () =>
    Effect.gen(function* () {
      const { rest, posts, credentials } = fakeRest(subscription);
      const events = yield* eventsOf(
        {
          ...rest,
          rest: (input) =>
            Effect.sync(() => {
              posts.push(input.body);
            }).pipe(
              Effect.andThen(
                Effect.fail(
                  new GitHubApiResponseError({
                    operation: "subscribe",
                    host: target.host,
                    status: 403,
                  }),
                ),
              ),
            ),
        },
        HttpClient.make(() => Effect.die("unexpected stream")),
      );
      yield* Stream.runDrain(events(target));
      yield* Stream.runDrain(events({ ...target, number: 22 }));
      assert.equal(posts.length, 1);
      assert.deepEqual(credentials, ["github.com", "github.com"]);
      yield* TestClock.adjust("61 minutes");
      yield* Stream.runDrain(events(target));
      assert.equal(posts.length, 2);
    }),
);

it.effect("a redirect or lost stream access ends the feed on the original account", () =>
  Effect.gen(function* () {
    for (const status of [307, 401, 403, 404]) {
      const { rest, credentials, deletes } = fakeRest(subscription);
      const events = yield* eventsOf(
        rest,
        HttpClient.make((request) =>
          Effect.gen(function* () {
            assert.equal(
              (yield* Effect.serviceOption(FetchHttpClient.RequestInit)).pipe(
                Option.map((init) => init.redirect),
                Option.getOrUndefined,
              ),
              "error",
            );
            return HttpClientResponse.fromWeb(request, new Response(null, { status }));
          }),
        ),
      );
      assert.equal(yield* Stream.runCount(events(target)), 0);
      assert.deepEqual(credentials, ["github.com"]);
      assert.deepEqual(deletes, ["event-subscriptions/1"]);
    }
  }),
);
