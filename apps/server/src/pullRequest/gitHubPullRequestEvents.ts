import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Sse from "effect/unstable/encoding/Sse";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/unstable/http";
import { ServerSettingsService } from "../serverSettings.ts";
import { GitHubApi, PinnedGitHubCredential } from "../sourceControl/GitHubApi.ts";
import type { PullRequestProviderApi } from "./PullRequestProvider.ts";

/** Readers fetch the pull request on every event, so check suites' conclusions go unused. */
const EVENT_TYPES = [
  "com.github.pull_request.review.submitted.v1",
  "com.github.pull_request.head.changed.v1",
  "com.github.pull_request.state.changed.v1",
  "com.github.pull_request.merge_conflict.v1",
  "com.github.pull_request.check_suite.status.changed.v1",
];
const API_ORIGIN = "https://api.github.com";
/** GitHub sends a keep-alive at least every 15 seconds while a stream is idle. */
const SILENCE_LIMIT = Duration.seconds(45);
/** A connection open this long was healthy, however it ended. */
const HEALTHY_AFTER = Duration.minutes(2);
/** GitHub enables event streams per account, so a refusal holds for a while. */
const REFUSED_PAUSE = Duration.hours(1);
/** Another watch ending may free a slot under the per-account subscription limit. */
const LIMIT_PAUSE = Duration.minutes(10);
const MAX_FAILURES = 6;
const MAX_BACKOFF_MS = 60_000;

const Subscription = Schema.Struct({
  id: Schema.Union([Schema.String, Schema.Int]),
  events_url: Schema.String,
});
const decodeSubscription = Schema.decodeUnknownOption(Schema.fromJsonString(Subscription));

const decodeStreamEnd = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ outcome: Schema.String })),
);

type Ending = "reconnect" | "renew" | "stop";

const endingOf = (data: string): Ending =>
  Option.match(decodeStreamEnd(data), {
    onNone: () => "reconnect",
    onSome: ({ outcome }) => (outcome === "subscription_ended" ? "renew" : "reconnect"),
  });

/** GitHub sends hints only. Always read through the same service as a polling watch. */
export const make = Effect.gen(function* () {
  const api = yield* GitHubApi;
  const http = yield* HttpClient.HttpClient;
  const settings = yield* ServerSettingsService;
  const enabled = settings.getSettings.pipe(
    Effect.map((value) => value.sourceControlProviders.github),
    Effect.orElseSucceed(() => false),
  );
  const pausedUntil = new Map<string, number>();

  const feed: NonNullable<PullRequestProviderApi["watchFeed"]> = Effect.fn(
    "GitHubPullRequestEvents.feed",
  )(function* ({ host, repository, number }) {
    if (
      host !== "github.com" ||
      !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repository) ||
      !Number.isSafeInteger(number) ||
      number <= 0 ||
      !(yield* enabled)
    )
      return null;
    const credential = yield* api.credential(host).pipe(Effect.option);
    if (Option.isNone(credential)) return null;
    const { token, fingerprint } = credential.value;
    const resourceUrl = `https://github.com/${repository}/pull/${number}`;
    const resourceKey = `${resourceUrl}\n${fingerprint}`;
    const now = yield* Clock.currentTimeMillis;
    for (const [key, until] of pausedUntil) if (until <= now) pausedUntil.delete(key);
    if (pausedUntil.has(resourceKey) || pausedUntil.has(fingerprint)) return null;

    const request = (input: Parameters<typeof api.rest>[0]) =>
      api.rest({ ...input, timeout: "10 seconds" }).pipe(
        Effect.provideService(PinnedGitHubCredential, {
          host,
          token,
          credentialFingerprint: fingerprint,
        }),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      );

    const subscribe = Effect.gen(function* () {
      if (!(yield* enabled)) return Option.none();
      const response = yield* request({
        host,
        operation: "subscribePullRequestEvents",
        method: "POST",
        path: "event-subscriptions",
        body: { resource_url: resourceUrl, event_types: EVENT_TYPES },
      }).pipe(
        Effect.tapError((error) =>
          Effect.gen(function* () {
            const at = yield* Clock.currentTimeMillis;
            if (error._tag === "GitHubApiNotFoundError") {
              pausedUntil.set(resourceKey, at + Duration.toMillis(REFUSED_PAUSE));
            } else if (
              error._tag === "GitHubApiResponseError" &&
              [403, 422].includes(error.status)
            ) {
              pausedUntil.set(
                fingerprint,
                at + Duration.toMillis(error.status === 403 ? REFUSED_PAUSE : LIMIT_PAUSE),
              );
            }
          }),
        ),
        Effect.option,
      );
      return Option.flatMap(response, ({ body }) => decodeSubscription(body));
    });

    const unsubscribe = Effect.fn("GitHubPullRequestEvents.unsubscribe")(function* (
      id: string | number,
    ) {
      if (!(yield* enabled)) return;
      const value = String(id);
      if (!value || value === "." || value === "..") return;
      yield* request({
        host,
        operation: "unsubscribePullRequestEvents",
        method: "DELETE",
        path: `event-subscriptions/${encodeURIComponent(value)}`,
      }).pipe(Effect.ignore);
    });

    const connection = (eventsUrl: string): Stream.Stream<"changed" | Ending> =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Never forward a GitHub credential to a stream on another origin or a redirect.
          const url = URL.parse(eventsUrl);
          if (url?.origin !== API_ORIGIN || url.username || url.password || !(yield* enabled)) {
            return Stream.succeed<Ending>("stop");
          }
          const response = yield* http
            .execute(
              HttpClientRequest.get(url.href).pipe(
                HttpClientRequest.bearerToken(Redacted.value(token)),
                HttpClientRequest.setHeaders({
                  accept: "text/event-stream",
                  "x-github-api-version": "2022-11-28",
                  "user-agent": "test-rig",
                }),
              ),
            )
            .pipe(
              Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
              Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
              Effect.timeout(SILENCE_LIMIT),
            );
          if (
            [401, 403, 404].includes(response.status) ||
            (response.status >= 300 && response.status < 400)
          ) {
            return Stream.succeed<Ending>("stop");
          }
          if (response.status !== 200) return Stream.succeed<Ending>("reconnect");
          return response.stream.pipe(
            Stream.timeoutOrElse({ duration: SILENCE_LIMIT, orElse: () => Stream.fail("silent") }),
            Stream.decodeText,
            Stream.pipeThroughChannel(Sse.decode()),
            Stream.map((frame): "changed" | Ending =>
              frame.event === "github.stream.end" ? endingOf(frame.data) : "changed",
            ),
            Stream.prepend(["changed" as const]),
            // A close without GitHub's end frame is reconnected like one with it.
            Stream.concat(Stream.succeed<Ending>("reconnect")),
            Stream.takeUntil((element) => element !== "changed"),
          );
        }),
      ).pipe(Stream.catch(() => Stream.succeed<Ending>("reconnect")));

    const backoff = Effect.fn("GitHubPullRequestEvents.backoff")(function* (failures: number) {
      const jitter = yield* Random.next;
      yield* Effect.sleep(
        Duration.millis(Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** failures) * (0.5 + jitter / 2)),
      );
    });

    /** Follows one subscription; sets `session.renew` when it needs replacing. */
    const follow = (
      session: { renew: boolean },
      eventsUrl: string,
      failuresSoFar: number,
    ): Stream.Stream<void> =>
      Stream.unwrap(
        Clock.currentTimeMillis.pipe(
          Effect.map((openedAt) => {
            let ending: Ending = "reconnect";
            let changes = 0;
            return connection(eventsUrl).pipe(
              Stream.flatMap((element) => {
                if (element === "changed") {
                  changes += 1;
                  return Stream.succeed(undefined);
                }
                ending = element;
                return Stream.empty;
              }),
              Stream.concat(
                Stream.unwrap(
                  Clock.currentTimeMillis.pipe(
                    Effect.map((closedAt) => {
                      // The first change is the opening; an event or a long life proves it worked.
                      const healthy =
                        changes > 1 || closedAt - openedAt >= Duration.toMillis(HEALTHY_AFTER);
                      const failures = healthy ? 0 : failuresSoFar + 1;
                      switch (ending) {
                        case "stop":
                          return Stream.empty;
                        case "renew":
                          session.renew = true;
                          return Stream.empty;
                        case "reconnect":
                          return failures > MAX_FAILURES
                            ? Stream.empty
                            : Stream.fromEffectDrain(backoff(failures)).pipe(
                                Stream.concat(follow(session, eventsUrl, failures)),
                              );
                      }
                    }),
                  ),
                ),
              ),
            );
          }),
        ),
      );

    /** One subscription, deleted once its stream has closed. */
    const subscription = (session: { renew: boolean }): Stream.Stream<void> =>
      Stream.unwrap(
        Effect.acquireRelease(subscribe, (held) =>
          Option.isSome(held) ? unsubscribe(held.value.id) : Effect.void,
        ).pipe(
          Effect.map(
            Option.match({
              onNone: () => Stream.empty,
              onSome: ({ events_url }) => follow(session, events_url, 0),
            }),
          ),
        ),
      );

    const subscribed = (): Stream.Stream<void> =>
      Stream.suspend(() => {
        const session = { renew: false };
        return subscription(session).pipe(
          Stream.concat(
            Stream.suspend(() =>
              session.renew
                ? Stream.fromEffectDrain(backoff(0)).pipe(Stream.concat(subscribed()))
                : Stream.empty,
            ),
          ),
        );
      });

    return { account: fingerprint, changes: subscribed() };
  });
  return feed;
});
