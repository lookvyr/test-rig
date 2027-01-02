import type { ContextMenuItem } from "@t3tools/contracts";
import {
  ArchiveIcon,
  CheckIcon,
  CircleCheckIcon,
  ClockIcon,
  CopyIcon,
  FolderIcon,
  GitBranchIcon,
  HashIcon,
  MailOpenIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  ShipWheelIcon,
  TimerIcon,
  type LucideIcon,
} from "lucide-react";
import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import { THREAD_ACTION_SHORTCUTS, type ThreadActionMenuId } from "./threadActionMenu.logic";

const ICONS: Record<string, LucideIcon> = {
  archive: ArchiveIcon,
  "circle-check": CircleCheckIcon,
  clock: ClockIcon,
  copy: CopyIcon,
  folder: FolderIcon,
  "git-branch": GitBranchIcon,
  hash: HashIcon,
  "mail-open": MailOpenIcon,
  "message-square-plus": MessageSquarePlusIcon,
  pencil: PencilIcon,
  pin: PinIcon,
  "pin-off": PinOffIcon,
  "refresh-cw": RefreshCwIcon,
  "ship-wheel": ShipWheelIcon,
  search: SearchIcon,
  settings: SettingsIcon,
  timer: TimerIcon,
};

type ThreadMenuItem = ContextMenuItem<ThreadActionMenuId>;
type PaletteItem = CommandPaletteActionItem | CommandPaletteSubmenuItem;

/** Current thread actions are searchable directly, including leaves such as Copy thread ID. */
export function buildCurrentThreadPaletteItems(
  menu: {
    readonly items: readonly ThreadMenuItem[];
    readonly run: (action: ThreadActionMenuId) => Promise<void>;
  } | null,
): PaletteItem[] {
  if (!menu) return [];
  const toRow = (item: ThreadMenuItem, parentDisabled = false): PaletteItem => {
    const Icon = item.icon ? ICONS[item.icon] : undefined;
    const disabled = parentDisabled || item.disabled === true;
    const common = {
      value: `thread-action:${item.id}`,
      searchTerms: [item.label],
      title: item.label,
      icon: Icon ? <Icon className={ITEM_ICON_CLASS} /> : null,
      disabled,
    };
    if (item.children) {
      return {
        ...common,
        kind: "submenu",
        addonIcon: Icon ? <Icon className={ADDON_ICON_CLASS} /> : null,
        groups: [
          {
            value: common.value,
            label: item.label,
            items: item.children.map((child) => toRow(child, disabled)),
          },
        ],
      };
    }
    const shortcutCommand = THREAD_ACTION_SHORTCUTS[item.id];
    return {
      ...common,
      kind: "action",
      ...(shortcutCommand ? { shortcutCommand } : {}),
      ...(item.checked ? { titleTrailingContent: <CheckIcon className={ITEM_ICON_CLASS} /> } : {}),
      run: async () => {
        // Let the command dialog restore composer focus before opening an
        // editor or another dialog. Clipboard writes retain the user gesture.
        if (["rename", "find", "project-settings", "link-pr", "snooze:custom"].includes(item.id)) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        }
        await menu.run(item.id);
      },
    };
  };
  // Permanent deletion stays in the explicit row and header menus, where
  // a user with confirmations off cannot invoke it by fuzzy search.
  return menu.items.filter((item) => item.id !== "delete").map((item) => toRow(item));
}
