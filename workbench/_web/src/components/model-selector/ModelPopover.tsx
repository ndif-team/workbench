"use client";

import * as React from "react";
import { Check, Search } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { PhoneMenu } from "@/components/ui/phone-menu";
import { popoverMenuShellClass } from "@/components/ui/pill-popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
    MODEL_STATUS,
    deriveHeat,
    splitRepo,
    heatRank,
    isModelRunnable,
} from "@/components/model-selector/status";
import type { Model } from "@/types/models";

/**
 * Rich model picker body — Base and Chat tabs over the open group's
 * heat-sorted rows + arrow-key navigation + a bottom fade while rows are
 * below the fold, under a search field where the host shows one. A row is its
 * status dot, name and publisher; the dot alone carries the status, named in
 * its tooltip. On a desktop the menu is sized to its text: rows a line and a
 * half tall, in a box no wider than a long model name with its publisher. A
 * phone has its own scale (`PhoneMenu`), with only the dot and name in a row.
 * Designed to be dropped inside any Popover or floating container.
 *
 * Hosted by:
 * - `ModelControl` (workspace header)
 * - `ModelPillOrSelect` on the landing page
 *
 * Caller owns the open/close state; this component is pure content.
 */

interface ModelPopoverProps {
    models: Model[];
    selectedName: string;
    onSelect: (name: string) => void;
    /** Optional content at the end of the tabs' line. Home's menu points
     * to the full catalog there. */
    aside?: React.ReactNode;
    /** A narrower menu (`ModelPopover.NARROW`), for a host whose tab line
     * holds only the tabs: a chart's menu on a desktop. */
    narrow?: boolean;
    /** Shows a search field over the tabs, which takes the focus as the menu
     * opens. A chart's menu shows it on a phone; no menu does on a desktop.
     * Defaults to false. */
    showSearch?: boolean;
    /** When true, only runnable (hot/warm) models are listed — cold models
     * must be deployed first and aren't offered as active choices. The
     * currently-selected model is always kept visible so the selection never
     * vanishes (e.g. a saved chart whose model has since gone cold). */
    selectableOnly?: boolean;
    /** Marks models that can't be selected in the current context (e.g. a
     * model the active tool doesn't support). Disabled rows stay visible but
     * greyed out, are skipped by keyboard nav, and show `disabledReason` on
     * hover so users understand why. */
    isModelDisabled?: (model: Model) => boolean;
    /** Tooltip text shown on a disabled row. */
    disabledReason?: string;
}

type ModelGroup = "base" | "chat";

/** The menu's width: room for a long model name with its publisher at the
 *  desktop's text size, and for the name alone at a phone's. */
ModelPopover.WIDTH = 300;
/** The width of a `narrow` menu: room for a long model name with the start
 *  of its publisher. */
ModelPopover.NARROW = 264;

/**
 * How far to pull the menu left of its trigger's left edge (a Radix
 * `alignOffset`, zero or negative) so it stays on screen: a host that turns
 * collision avoidance off, to keep the menu from flipping up, loses the
 * sideways shift too. `narrow` is the menu's own.
 */
ModelPopover.alignOffsetFor = (trigger: HTMLElement | null, narrow = false): number => {
    if (!trigger) return 0;
    const margin = 8;
    const own = narrow ? ModelPopover.NARROW : ModelPopover.WIDTH;
    const width = Math.min(own, window.innerWidth - 2 * margin);
    const overflow = trigger.getBoundingClientRect().left + width - (window.innerWidth - margin);
    return overflow > 0 ? -overflow : 0;
};

export function ModelPopover({
    models,
    selectedName,
    onSelect,
    aside,
    narrow = false,
    showSearch = false,
    selectableOnly = false,
    isModelDisabled,
    disabledReason,
}: ModelPopoverProps) {
    const isDisabled = React.useCallback(
        (m: Model) => (isModelDisabled ? isModelDisabled(m) : false),
        [isModelDisabled],
    );
    // Search query is owned internally; consumers that hide the search
    // (showSearch=false) don't need to thread dead state through.
    const [query, setQuery] = React.useState("");

    // Without a search field to take it, the focus goes to the menu itself
    // as it opens, so its keys work and no tab is ringed.
    const menuRef = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
        if (!showSearch) menuRef.current?.focus();
    }, [showSearch]);

    // Filter (case-insensitive substring on name + org) and sort by heat
    // within each group — hot first, then warm, cold, etc. The currently
    // selected model is pinned to the top of its group so users always see
    // where they are. Ties broken alphabetically.
    const { base, chat } = React.useMemo(() => {
        const q = query.trim().toLowerCase();
        const matches = (m: Model) => {
            // Hide non-runnable (cold) models when the host asks for
            // selectable-only, but never hide the current selection.
            if (selectableOnly && !isModelRunnable(m) && m.name !== selectedName) {
                return false;
            }
            if (!q) return true;
            const { org, label } = splitRepo(m.name);
            return label.toLowerCase().includes(q) || org.toLowerCase().includes(q);
        };
        const compare = (a: Model, b: Model) => {
            if (a.name === selectedName) return -1;
            if (b.name === selectedName) return 1;
            // Models the active tool doesn't support sink to the bottom of the
            // group (below every selectable model), so the usable options stay
            // at the top when a restricted tool (e.g. j-lens) is active.
            const da = isDisabled(a) ? 1 : 0;
            const db = isDisabled(b) ? 1 : 0;
            if (da !== db) return da - db;
            return (
                heatRank(a) - heatRank(b) ||
                splitRepo(a.name).label.localeCompare(splitRepo(b.name).label)
            );
        };
        const base = models.filter((m) => !m.is_chat && matches(m)).sort(compare);
        const chat = models.filter((m) => m.is_chat && matches(m)).sort(compare);
        return { base, chat };
    }, [models, query, selectedName, selectableOnly, isDisabled]);

    const [tab, setTab] = React.useState<ModelGroup>(() =>
        models.find((m) => m.name === selectedName)?.is_chat ? "chat" : "base",
    );
    // Keyboard navigation and Enter stay within the open group.
    const flat = tab === "chat" ? chat : base;

    // A search that matches nothing in the open group and something in the
    // other one opens that one, so a name typed in full always finds its row.
    React.useEffect(() => {
        if (!query.trim()) return;
        if (tab === "base" && base.length === 0 && chat.length > 0) setTab("chat");
        if (tab === "chat" && chat.length === 0 && base.length > 0) setTab("base");
    }, [query, tab, base.length, chat.length]);

    // Track the highlighted row by model NAME, not index. When the list
    // re-sorts (e.g. selecting a model pins it to the top), the index of the
    // highlighted model changes — anchoring on the name keeps the cursor on
    // the same model rather than jumping to whatever now sits at that index.
    const [activeName, setActiveName] = React.useState<string | null>(null);
    const rowRefs = React.useRef<Map<string, HTMLButtonElement | null>>(new Map());

    const active = React.useMemo(() => {
        const i = flat.findIndex((m) => m.name === activeName);
        return i === -1 ? 0 : i;
    }, [flat, activeName]);

    // Reset highlight to the selected model whenever the filter changes.
    React.useEffect(() => {
        if (flat.length === 0) {
            setActiveName(null);
            return;
        }
        const selected = flat.find((m) => m.name === selectedName);
        setActiveName((selected ?? flat[0]).name);
        // Intentionally only resets on a query or tab change.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [query, tab]);

    React.useEffect(() => {
        const name = flat[active]?.name;
        if (name) rowRefs.current.get(name)?.scrollIntoView({ block: "nearest" });
    }, [active, flat]);

    const moveActive = (delta: number) => {
        if (flat.length === 0) return;
        // Skip over disabled rows so keyboard nav lands only on selectable
        // models. Bail after a full loop if every row is disabled.
        let next = active;
        for (let i = 0; i < flat.length; i++) {
            next = (next + delta + flat.length) % flat.length;
            if (!isDisabled(flat[next])) break;
        }
        setActiveName(flat[next].name);
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === "ArrowDown") {
            e.preventDefault();
            moveActive(1);
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            moveActive(-1);
        } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !query) {
            // ← and → switch tabs, unless they are moving through a search.
            e.preventDefault();
            setTab((t) => (t === "base" ? "chat" : "base"));
        } else if (e.key === "Enter") {
            e.preventDefault();
            const target = flat[active];
            if (target && !isDisabled(target)) onSelect(target.name);
        }
        // esc is handled by the host Popover.
    };

    return (
        <div
            ref={menuRef}
            tabIndex={-1}
            onKeyDown={onKeyDown}
            // Cap to the room below the trigger (Radix var, inherited) so a tall
            // menu scrolls instead of flipping up or running off-screen.
            style={{
                width: narrow ? ModelPopover.NARROW : ModelPopover.WIDTH,
                maxHeight: "var(--radix-popover-content-available-height)",
            }}
            className={cn(
                popoverMenuShellClass(false),
                "flex max-w-[calc(100vw-1rem)] flex-col outline-none",
            )}
        >
            {/* Search */}
            {showSearch && (
                <div
                    className={cn(
                        "flex shrink-0 items-center gap-2 px-3 py-2.5 border-b",
                        PhoneMenu.SEARCH,
                    )}
                >
                    <Search className="size-3.5 text-muted-foreground shrink-0 max-md:size-4" />
                    <input
                        autoFocus
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search models…"
                        aria-label="Search models"
                        className={cn(
                            "flex-1 bg-transparent outline-none text-sm placeholder:text-muted-foreground min-w-0",
                            PhoneMenu.SEARCH_INPUT,
                        )}
                    />
                    <kbd
                        className={cn(
                            "text-xs px-1.5 py-0.5 border rounded font-mono max-sm:hidden",
                            "text-muted-foreground shrink-0",
                        )}
                    >
                        esc
                    </kbd>
                </div>
            )}

            <div className="flex shrink-0 items-center gap-2 border-b px-1.5 py-1 max-md:px-2 max-md:py-1.5">
                <div
                    role="tablist"
                    aria-label="Model type"
                    className="flex items-center gap-0.5 max-md:gap-1"
                >
                    {(
                        [
                            ["base", "Base", base.length],
                            ["chat", "Chat", chat.length],
                        ] as const
                    ).map(([value, label, count]) => (
                        <Button
                            key={value}
                            type="button"
                            role="tab"
                            aria-selected={tab === value}
                            variant="ghost"
                            size="sm"
                            onClick={() => setTab(value)}
                            className={cn(
                                "h-6 gap-1 px-1.5 text-xs text-muted-foreground",
                                PhoneMenu.TAB,
                                tab === value && "bg-accent text-foreground dark:bg-accent/50",
                            )}
                        >
                            {label}
                            <span className="tabular-nums text-muted-foreground">{count}</span>
                        </Button>
                    ))}
                </div>
                {aside && <div className="ml-auto min-w-0">{aside}</div>}
            </div>

            {/* The open group's rows, which scroll inside their own cap. */}
            <div role="tabpanel" className="flex min-h-0 flex-auto flex-col overflow-y-auto">
                {flat.length === 0 ? (
                    <div
                        className={cn(
                            "px-3 py-4 text-center text-xs text-muted-foreground max-md:py-6",
                            PhoneMenu.NOTE,
                        )}
                    >
                        {query ? (
                            <>No models match &ldquo;{query}&rdquo;.</>
                        ) : (
                            `No ${tab === "chat" ? "chat" : "base"} models are available right now.`
                        )}
                    </div>
                ) : (
                    <Group
                        rows={flat}
                        selectedName={selectedName}
                        activeName={flat[active]?.name}
                        onSelect={onSelect}
                        onHover={setActiveName}
                        rowRefs={rowRefs}
                        isDisabled={isDisabled}
                        disabledReason={disabledReason}
                    />
                )}
            </div>
        </div>
    );
}

/** The open group's rows, in a list that scrolls and fades at its foot while
 *  more rows are below. */
function Group({
    rows,
    selectedName,
    activeName,
    onSelect,
    onHover,
    rowRefs,
    isDisabled,
    disabledReason,
}: {
    rows: Model[];
    selectedName: string;
    activeName: string | undefined;
    onSelect: (name: string) => void;
    onHover: (name: string) => void;
    rowRefs: React.MutableRefObject<Map<string, HTMLButtonElement | null>>;
    isDisabled: (model: Model) => boolean;
    disabledReason?: string;
}) {
    // The list keeps the popover compact and signals rows below the fold with a
    // soft bottom mask, which goes once it's scrolled to the end.
    const listRef = React.useRef<HTMLDivElement>(null);
    const [moreBelow, setMoreBelow] = React.useState(false);
    const measure = React.useCallback(() => {
        const list = listRef.current;
        if (list) setMoreBelow(list.scrollHeight - list.scrollTop - list.clientHeight > 1);
    }, []);
    React.useLayoutEffect(measure, [measure, rows.length]);
    const fadeMask = moreBelow
        ? "linear-gradient(to bottom, black 0%, black calc(100% - 36px), transparent 100%)"
        : undefined;

    return (
        <section className="flex flex-col pt-1">
            <div
                ref={listRef}
                onScroll={measure}
                className="max-h-52 overflow-y-auto pb-1 max-md:max-h-64"
                style={fadeMask ? { maskImage: fadeMask, WebkitMaskImage: fadeMask } : undefined}
            >
                {rows.map((m) => (
                    <Row
                        key={m.name}
                        model={m}
                        selected={m.name === selectedName}
                        active={m.name === activeName}
                        disabled={isDisabled(m)}
                        disabledReason={disabledReason}
                        onSelect={() => onSelect(m.name)}
                        onHover={() => onHover(m.name)}
                        ref={(el) => {
                            rowRefs.current.set(m.name, el);
                        }}
                    />
                ))}
            </div>
        </section>
    );
}

interface RowProps {
    model: Model;
    selected: boolean;
    active: boolean;
    disabled?: boolean;
    disabledReason?: string;
    onSelect: () => void;
    onHover: () => void;
}

const Row = React.forwardRef<HTMLButtonElement, RowProps>(function Row(
    { model, selected, active, disabled = false, disabledReason, onSelect, onHover },
    ref,
) {
    const { org, label } = splitRepo(model.name);
    const heat = deriveHeat(model);
    const meta = MODEL_STATUS[heat];
    // A gated/unavailable model, or one the active tool doesn't support, reads
    // as muted; a tool-unsupported model is additionally non-selectable.
    const muted = heat === "gated" || heat === "unavailable" || disabled;

    const button = (
        <button
            ref={ref}
            type="button"
            role="menuitem"
            aria-current={selected ? "true" : undefined}
            aria-disabled={disabled || undefined}
            onClick={disabled ? undefined : onSelect}
            onMouseEnter={onHover}
            onFocus={onHover}
            className={cn(
                "w-full grid items-center text-left outline-none",
                disabled ? "cursor-not-allowed" : "cursor-pointer",
                "grid-cols-[8px_1fr_auto] gap-2.5 border-l-2 px-2.5 py-1",
                PhoneMenu.ROW,
                "max-md:grid-cols-[10px_1fr_auto]",
                selected
                    ? cn("border-primary bg-primary/[0.06]", PhoneMenu.ROW_INSET_MARKED)
                    : cn("border-transparent", PhoneMenu.ROW_INSET),
                muted && "opacity-70",
            )}
        >
            <span
                title={`${meta.label}: ${meta.detail}`}
                className={cn("size-2 rounded-full", PhoneMenu.DOT)}
                style={{
                    backgroundColor: meta.color,
                    boxShadow: `0 0 0 3px color-mix(in oklab, ${meta.color} 13%, transparent)`,
                }}
            >
                <span className="sr-only">{meta.label}</span>
            </span>
            {/* One line: the name keeps its room and its publisher is cut to
                what is left. With no room for even a letter of it, the
                publisher wraps under the name, out of sight. */}
            <span className="flex h-4 min-w-0 flex-wrap content-start gap-x-2 overflow-hidden max-md:h-5">
                <span
                    className={cn(
                        "max-w-full flex-none truncate font-mono text-xs",
                        PhoneMenu.MONO,
                        selected ? "font-semibold" : "font-medium",
                        muted ? "text-muted-foreground" : "text-foreground",
                    )}
                >
                    {label}
                </span>
                {org && (
                    <span className="min-w-0 max-w-max grow basis-5 truncate text-xs text-muted-foreground max-md:hidden">
                        {org}
                    </span>
                )}
            </span>
            {/* The row ends in the selected one's check and nothing else: the
                dot carries the status. */}
            <span className="inline-flex items-center text-primary">
                {selected && <Check className={cn("size-3", PhoneMenu.CHECK)} />}
            </span>
        </button>
    );

    // A disabled row explains itself on hover (why the active tool can't use
    // this model). `asChild` keeps the button as the trigger; `pointer-events`
    // stays enabled on the button so the tooltip still fires despite the
    // not-allowed cursor.
    if (disabled && disabledReason) {
        return (
            <Tooltip>
                <TooltipTrigger asChild>{button}</TooltipTrigger>
                <TooltipContent side="right">{disabledReason}</TooltipContent>
            </Tooltip>
        );
    }

    return button;
});
