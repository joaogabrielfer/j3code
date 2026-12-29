/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts";
import { useState } from "react";
import { CheckIcon, ChevronRightIcon, SearchIcon, StarIcon, XIcon } from "~/classicIcons";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ROW_CLASS,
} from "~/components/chat/threadDetailsPanelStyles";
import { cn } from "~/lib/utils";

const FAVORITE_MODELS_STORAGE_KEY = "j3:favorite-models";
const COLLAPSED_SECTIONS_STORAGE_KEY = "j3:collapsed-model-sections";
const FAVORITES_SECTION_ID = "__favorites__";

const FREE_TOKEN_PATTERN = /(?:^|[\s/(\-_:])free(?:$|[\s/)\-_:])/i;
const LEGACY_TOKEN_PATTERN = /(?:^|[\s/(\-_:])legacy(?:$|[\s/)\-_:])/i;

const OPENCODE_SUBSECTION_ORDER = [
  "opencode-api",
  "opencode-go",
  "opencode-go-legacy",
  "other",
] as const;

type OpenCodeSubsectionId = (typeof OPENCODE_SUBSECTION_ORDER)[number];

const OPENCODE_SUBSECTION_LABELS: Record<OpenCodeSubsectionId, string> = {
  "opencode-api": "OpenCode API",
  "opencode-go": "OpenCode Go",
  "opencode-go-legacy": "OpenCode Go Legacy",
  other: "Other",
};

interface ResolvedModelItem {
  readonly key: string;
  readonly provider: ServerProvider;
  readonly providerLabel: string;
  readonly model: ServerProviderModel;
  readonly isFree: boolean;
  readonly sectionId: string;
  readonly sectionLabel: string | null;
}

interface ModelSubsectionGroup {
  readonly id: string;
  readonly label: string;
  readonly items: ReadonlyArray<ResolvedModelItem>;
}

interface ProviderGroup {
  readonly provider: ServerProvider;
  readonly label: string;
  readonly subsections: ReadonlyArray<ModelSubsectionGroup>;
  readonly flatItems: ReadonlyArray<ResolvedModelItem>;
  readonly allItems: ReadonlyArray<ResolvedModelItem>;
}

export function canonicalModelKey(instanceId: string, slug: string): string {
  return `${instanceId}/${slug}`;
}

export function buildExactModelKeySet(providers: ReadonlyArray<ServerProvider>): Set<string> {
  const keys = new Set<string>();
  for (const provider of providers) {
    for (const model of provider.models) {
      keys.add(canonicalModelKey(provider.instanceId, model.slug).toLowerCase());
      keys.add(model.slug.trim().toLowerCase());
    }
  }
  return keys;
}

export function allowedEntryMatchesModel(
  entry: string,
  instanceId: string,
  slug: string,
  exactKeys: ReadonlySet<string>,
): boolean {
  const normalizedEntry = entry.trim().toLowerCase();
  if (!normalizedEntry) return false;
  const normalizedInstance = instanceId.trim().toLowerCase();
  const normalizedSlug = slug.trim().toLowerCase();
  const normalizedFull = `${normalizedInstance}/${normalizedSlug}`;
  if (normalizedEntry === normalizedFull || normalizedEntry === normalizedSlug) {
    return true;
  }
  // Handle legacy defaults like "opencode/deepseek-v4.1-flash" matching
  // "opencode/opencode-go/deepseek-v4.1-flash" when no exact model has that key.
  if (!exactKeys.has(normalizedEntry)) {
    const tail = normalizedSlug.includes("/")
      ? normalizedSlug.slice(normalizedSlug.lastIndexOf("/") + 1)
      : normalizedSlug;
    if (normalizedEntry === tail || normalizedEntry === `${normalizedInstance}/${tail}`) {
      return true;
    }
  }
  return false;
}

export function isAllowedModelSelected(
  allowedWorkers: ReadonlyArray<string>,
  instanceId: string,
  slug: string,
  exactKeys: ReadonlySet<string>,
): boolean {
  return allowedWorkers.some((entry) =>
    allowedEntryMatchesModel(entry, instanceId, slug, exactKeys),
  );
}

export function toggleAllowedModelEntry(
  allowedWorkers: ReadonlyArray<string>,
  instanceId: string,
  slug: string,
  exactKeys: ReadonlySet<string>,
): ReadonlyArray<string> {
  if (isAllowedModelSelected(allowedWorkers, instanceId, slug, exactKeys)) {
    return allowedWorkers.filter(
      (entry) => !allowedEntryMatchesModel(entry, instanceId, slug, exactKeys),
    );
  }
  return [...allowedWorkers, canonicalModelKey(instanceId, slug)];
}

export function formatAllowedModelsSummary(
  allowedWorkers: ReadonlyArray<string>,
  providers: ReadonlyArray<ServerProvider>,
): string {
  if (allowedWorkers.length === 0) return "Agent picks";
  const exactKeys = buildExactModelKeySet(providers);
  const matchedKeys = new Set<string>();
  const matchedNames: string[] = [];
  let unmatchedCount = 0;

  for (const entry of allowedWorkers) {
    let found = false;
    for (const provider of providers) {
      for (const model of provider.models) {
        if (allowedEntryMatchesModel(entry, provider.instanceId, model.slug, exactKeys)) {
          const key = canonicalModelKey(provider.instanceId, model.slug);
          if (!matchedKeys.has(key)) {
            matchedKeys.add(key);
            matchedNames.push(model.name);
          }
          found = true;
        }
      }
    }
    if (!found) unmatchedCount += 1;
  }

  const totalCount = matchedKeys.size + unmatchedCount;
  if (totalCount === 1) {
    if (matchedNames.length === 1) return matchedNames[0] ?? "1 model";
    const first = allowedWorkers[0] ?? "";
    const withoutProvider = first.includes("/") ? first.split("/").slice(1).join("/") : first;
    return withoutProvider || first;
  }
  return `${totalCount} models`;
}

function readStringListStorage(key: string): string[] {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

function writeStringListStorage(key: string, values: ReadonlyArray<string>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(values));
  } catch {
    // Ignore storage quota or privacy mode errors.
  }
}

function providerDisplayLabel(provider: ServerProvider): string {
  if (provider.displayName?.trim()) return provider.displayName.trim();
  const driver = provider.driver;
  if (driver === "opencode") return "OpenCode";
  return driver.charAt(0).toUpperCase() + driver.slice(1);
}

function isFreeModel(model: ServerProviderModel): boolean {
  return FREE_TOKEN_PATTERN.test(model.slug) || FREE_TOKEN_PATTERN.test(model.name);
}

function isLegacyModel(model: ServerProviderModel): boolean {
  return (
    model.isLegacy === true ||
    LEGACY_TOKEN_PATTERN.test(model.slug) ||
    LEGACY_TOKEN_PATTERN.test(model.name)
  );
}

function isOpenCodeLikeProvider(provider: ServerProvider): boolean {
  if (provider.driver === "opencode" || provider.instanceId.toLowerCase().includes("opencode")) {
    return true;
  }
  return provider.models.some((model) => {
    const slug = model.slug.toLowerCase();
    return slug.startsWith("opencode/") || slug.startsWith("opencode-go/");
  });
}

function classifyOpenCodeModel(model: ServerProviderModel): OpenCodeSubsectionId {
  const slugLower = model.slug.toLowerCase();
  const subProviderLower = model.subProvider?.trim().toLowerCase() ?? "";

  if (isLegacyModel(model)) {
    return "opencode-go-legacy";
  }
  if (
    slugLower.startsWith("opencode-go/") ||
    subProviderLower === "opencode go" ||
    subProviderLower === "opencode-go"
  ) {
    return "opencode-go";
  }
  if (
    slugLower.startsWith("opencode/") ||
    isFreeModel(model) ||
    subProviderLower === "opencode api"
  ) {
    return "opencode-api";
  }
  return "other";
}

function buildProviderGroup(provider: ServerProvider): ProviderGroup {
  const label = providerDisplayLabel(provider);
  const openCodeLike = isOpenCodeLikeProvider(provider);

  if (openCodeLike) {
    const buckets = new Map<OpenCodeSubsectionId, ResolvedModelItem[]>();
    const allItems: ResolvedModelItem[] = [];
    for (const model of provider.models) {
      const subsectionId = classifyOpenCodeModel(model);
      const subsectionLabel = OPENCODE_SUBSECTION_LABELS[subsectionId];
      const item: ResolvedModelItem = {
        key: canonicalModelKey(provider.instanceId, model.slug),
        provider,
        providerLabel: label,
        model,
        isFree: isFreeModel(model),
        sectionId: `sub:${provider.instanceId}:${subsectionId}`,
        sectionLabel: subsectionLabel,
      };
      allItems.push(item);
      const list = buckets.get(subsectionId);
      if (list) list.push(item);
      else buckets.set(subsectionId, [item]);
    }
    const subsections: ModelSubsectionGroup[] = [];
    for (const id of OPENCODE_SUBSECTION_ORDER) {
      const items = buckets.get(id);
      if (!items || items.length === 0) continue;
      subsections.push({
        id: `sub:${provider.instanceId}:${id}`,
        label: OPENCODE_SUBSECTION_LABELS[id],
        items,
      });
    }
    return {
      provider,
      label,
      subsections,
      flatItems: [],
      allItems,
    };
  }

  const subProviderBuckets = new Map<string, ResolvedModelItem[]>();
  const allItems: ResolvedModelItem[] = [];
  for (const model of provider.models) {
    const subLabel = model.subProvider?.trim() || "Other";
    const item: ResolvedModelItem = {
      key: canonicalModelKey(provider.instanceId, model.slug),
      provider,
      providerLabel: label,
      model,
      isFree: isFreeModel(model),
      sectionId: `sub:${provider.instanceId}:${subLabel.toLowerCase()}`,
      sectionLabel: model.subProvider?.trim() || null,
    };
    allItems.push(item);
    const list = subProviderBuckets.get(subLabel);
    if (list) list.push(item);
    else subProviderBuckets.set(subLabel, [item]);
  }

  const hasExplicitMultipleSubProviders =
    provider.models.some((model) => Boolean(model.subProvider?.trim())) &&
    subProviderBuckets.size > 1;

  if (hasExplicitMultipleSubProviders) {
    const subsections: ModelSubsectionGroup[] = [];
    for (const [subLabel, items] of subProviderBuckets) {
      subsections.push({
        id: `sub:${provider.instanceId}:${subLabel.toLowerCase()}`,
        label: subLabel,
        items,
      });
    }
    return {
      provider,
      label,
      subsections,
      flatItems: [],
      allItems,
    };
  }

  return {
    provider,
    label,
    subsections: [],
    flatItems: allItems,
    allItems,
  };
}

function matchesSearchQuery(item: ResolvedModelItem, query: string): boolean {
  if (!query) return true;
  return (
    item.model.name.toLowerCase().includes(query) ||
    item.model.slug.toLowerCase().includes(query) ||
    (item.model.subProvider?.toLowerCase().includes(query) ?? false) ||
    item.providerLabel.toLowerCase().includes(query) ||
    item.provider.driver.toLowerCase().includes(query) ||
    item.provider.instanceId.toLowerCase().includes(query) ||
    (item.sectionLabel?.toLowerCase().includes(query) ?? false)
  );
}

export function ModelGroupPicker(props: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly allowedWorkers: ReadonlyArray<string>;
  readonly onToggleModel: (instanceId: string, slug: string) => void;
  readonly onSelectAgentPicks: () => void;
}) {
  const [search, setSearch] = useState("");
  const [favorites, setFavorites] = useState<string[]>(() =>
    readStringListStorage(FAVORITE_MODELS_STORAGE_KEY),
  );
  const [collapsedSections, setCollapsedSections] = useState<string[]>(() =>
    readStringListStorage(COLLAPSED_SECTIONS_STORAGE_KEY),
  );

  const exactKeys = buildExactModelKeySet(props.providers);
  const collapsedSet = new Set(collapsedSections);
  const trimmedQuery = search.trim();
  const normalizedQuery = trimmedQuery.toLowerCase();
  const isSearching = normalizedQuery.length > 0;

  const isFavoriteItem = (item: ResolvedModelItem) =>
    isAllowedModelSelected(favorites, item.provider.instanceId, item.model.slug, exactKeys);

  const toggleFavorite = (item: ResolvedModelItem) => {
    const next = isFavoriteItem(item)
      ? favorites.filter(
          (entry) =>
            !allowedEntryMatchesModel(entry, item.provider.instanceId, item.model.slug, exactKeys),
        )
      : [...favorites, item.key];
    setFavorites(next);
    writeStringListStorage(FAVORITE_MODELS_STORAGE_KEY, next);
  };

  const toggleSection = (sectionId: string) => {
    const next = collapsedSet.has(sectionId)
      ? collapsedSections.filter((id) => id !== sectionId)
      : [...collapsedSections, sectionId];
    setCollapsedSections(next);
    writeStringListStorage(COLLAPSED_SECTIONS_STORAGE_KEY, next);
  };

  const isSectionOpen = (sectionId: string) => isSearching || !collapsedSet.has(sectionId);

  const groups = props.providers
    .map(buildProviderGroup)
    .map((group) => {
      if (!isSearching) return group;
      const filteredSubsections = group.subsections
        .map((sub) => ({
          ...sub,
          items: sub.items.filter((item) => matchesSearchQuery(item, normalizedQuery)),
        }))
        .filter((sub) => sub.items.length > 0);
      const filteredFlatItems = group.flatItems.filter((item) =>
        matchesSearchQuery(item, normalizedQuery),
      );
      const filteredAllItems = [
        ...filteredSubsections.flatMap((sub) => sub.items),
        ...filteredFlatItems,
      ];
      return {
        ...group,
        subsections: filteredSubsections,
        flatItems: filteredFlatItems,
        allItems: filteredAllItems,
      };
    })
    .filter((group) => group.allItems.length > 0);

  const allMatchingItems = groups.flatMap((group) => group.allItems);
  const favoriteItems = allMatchingItems.filter(isFavoriteItem);
  const hasMatches = allMatchingItems.length > 0;
  const favoritesOpen = isSectionOpen(FAVORITES_SECTION_ID);

  return (
    <>
      <div data-workspace-rows>
        <div data-thread-details-block className="flex flex-col gap-1">
          <label className="flex h-7.5 min-w-0 items-center gap-1.5 rounded-lg bg-foreground/[0.04] px-2 ring-1 ring-inset ring-foreground/[0.06] transition-shadow focus-within:ring-ring">
            <SearchIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/75" />
            <input
              type="text"
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
              placeholder="Search models..."
              aria-label="Search models"
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/70 outline-none"
            />
            {trimmedQuery ? (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="Clear search"
                className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <XIcon aria-hidden className="size-3" />
              </button>
            ) : null}
          </label>

          <button
            type="button"
            onClick={props.onSelectAgentPicks}
            aria-pressed={props.allowedWorkers.length === 0}
            className={cn(
              THREAD_DETAILS_PANEL_ROW_CLASS,
              "group/model flex cursor-pointer items-center justify-between outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
            )}
          >
            <span className="min-w-0 truncate text-xs font-medium text-foreground/90">
              Agent picks
            </span>
            <SelectionCircle selected={props.allowedWorkers.length === 0} />
          </button>
        </div>
      </div>

      {favoriteItems.length > 0 ? (
        <div data-workspace-rows>
          <div data-thread-details-block>
            <SectionHeader
              label="Favorites"
              icon={StarIcon}
              open={favoritesOpen}
              count={favoriteItems.length}
              selectedCount={
                favoriteItems.filter((item) =>
                  isAllowedModelSelected(
                    props.allowedWorkers,
                    item.provider.instanceId,
                    item.model.slug,
                    exactKeys,
                  ),
                ).length
              }
              onToggle={() => toggleSection(FAVORITES_SECTION_ID)}
            />
            <CollapsibleBody open={favoritesOpen}>
              <div className="flex flex-col gap-0.5 pt-0.5">
                {favoriteItems.map((item) => (
                  <ModelRow
                    key={`fav:${item.key}`}
                    item={item}
                    providerHint={item.providerLabel}
                    selected={isAllowedModelSelected(
                      props.allowedWorkers,
                      item.provider.instanceId,
                      item.model.slug,
                      exactKeys,
                    )}
                    isFavorite
                    onToggle={() => props.onToggleModel(item.provider.instanceId, item.model.slug)}
                    onToggleFavorite={() => toggleFavorite(item)}
                  />
                ))}
              </div>
            </CollapsibleBody>
          </div>
        </div>
      ) : null}

      {!hasMatches ? (
        <div data-workspace-rows>
          <div
            data-thread-details-block
            className="px-2.5 py-3 text-center text-xs text-muted-foreground"
          >
            {isSearching ? `No models match "${trimmedQuery}".` : "No enabled models available."}
          </div>
        </div>
      ) : (
        groups.map((group) => {
          const providerSectionId = `provider:${group.provider.instanceId}`;
          const providerOpen = isSectionOpen(providerSectionId);
          const providerSelectedCount = group.allItems.filter((item) =>
            isAllowedModelSelected(
              props.allowedWorkers,
              item.provider.instanceId,
              item.model.slug,
              exactKeys,
            ),
          ).length;

          return (
            <div key={group.provider.instanceId} data-workspace-rows>
              <div data-thread-details-block>
                <SectionHeader
                  label={group.label}
                  open={providerOpen}
                  count={group.allItems.length}
                  selectedCount={providerSelectedCount}
                  onToggle={() => toggleSection(providerSectionId)}
                />
                <CollapsibleBody open={providerOpen}>
                  {group.subsections.length > 0 ? (
                    <div className="flex flex-col gap-1 pt-0.5">
                      {group.subsections.map((subsection) => {
                        const subOpen = isSectionOpen(subsection.id);
                        const subSelectedCount = subsection.items.filter((item) =>
                          isAllowedModelSelected(
                            props.allowedWorkers,
                            item.provider.instanceId,
                            item.model.slug,
                            exactKeys,
                          ),
                        ).length;

                        return (
                          <div key={subsection.id} className="flex flex-col">
                            <button
                              type="button"
                              aria-expanded={subOpen}
                              onClick={() => toggleSection(subsection.id)}
                              className="flex h-6.5 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-2xs font-medium text-muted-foreground outline-none transition-colors hover:bg-black/[0.03] hover:text-foreground/90 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.06]"
                            >
                              <ChevronRightIcon
                                aria-hidden
                                data-j3-collapsible-chevron={subOpen ? "open" : "closed"}
                                className="size-3 shrink-0 text-muted-foreground/80"
                              />
                              <span className="min-w-0 truncate">{subsection.label}</span>
                              {!subOpen && subSelectedCount > 0 ? (
                                <span className="ms-auto shrink-0 rounded-full bg-foreground/[0.08] px-1.5 py-0.5 text-2xs leading-none font-medium text-foreground/85 tabular-nums">
                                  {subSelectedCount}
                                </span>
                              ) : (
                                <span className="ms-auto shrink-0 text-2xs text-muted-foreground/60 tabular-nums">
                                  {subsection.items.length}
                                </span>
                              )}
                            </button>
                            <CollapsibleBody open={subOpen}>
                              <div className="flex flex-col gap-0.5 pt-0.5">
                                {subsection.items.map((item) => (
                                  <ModelRow
                                    key={item.key}
                                    item={item}
                                    indented
                                    selected={isAllowedModelSelected(
                                      props.allowedWorkers,
                                      item.provider.instanceId,
                                      item.model.slug,
                                      exactKeys,
                                    )}
                                    isFavorite={isFavoriteItem(item)}
                                    onToggle={() =>
                                      props.onToggleModel(item.provider.instanceId, item.model.slug)
                                    }
                                    onToggleFavorite={() => toggleFavorite(item)}
                                  />
                                ))}
                              </div>
                            </CollapsibleBody>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="flex flex-col gap-0.5 pt-0.5">
                      {group.flatItems.map((item) => (
                        <ModelRow
                          key={item.key}
                          item={item}
                          selected={isAllowedModelSelected(
                            props.allowedWorkers,
                            item.provider.instanceId,
                            item.model.slug,
                            exactKeys,
                          )}
                          isFavorite={isFavoriteItem(item)}
                          onToggle={() =>
                            props.onToggleModel(item.provider.instanceId, item.model.slug)
                          }
                          onToggleFavorite={() => toggleFavorite(item)}
                        />
                      ))}
                    </div>
                  )}
                </CollapsibleBody>
              </div>
            </div>
          );
        })
      )}
    </>
  );
}

function SectionHeader(props: {
  readonly label: string;
  readonly icon?: typeof StarIcon;
  readonly open: boolean;
  readonly count: number;
  readonly selectedCount: number;
  readonly onToggle: () => void;
}) {
  const Icon = props.icon;
  return (
    <button
      type="button"
      aria-expanded={props.open}
      onClick={props.onToggle}
      className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 text-left outline-none transition-colors hover:bg-black/[0.035] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]"
    >
      <ChevronRightIcon
        aria-hidden
        data-j3-collapsible-chevron={props.open ? "open" : "closed"}
        className={cn(THREAD_DETAILS_PANEL_CHEVRON_CLASS, "size-3.5")}
      />
      {Icon ? <Icon aria-hidden className="size-3 shrink-0 fill-current text-warning" /> : null}
      <span className="min-w-0 truncate text-xs font-medium text-foreground/85">{props.label}</span>
      {!props.open && props.selectedCount > 0 ? (
        <span className="ms-auto shrink-0 rounded-full bg-foreground/[0.09] px-1.5 py-0.5 text-2xs leading-none font-medium text-foreground/90 tabular-nums">
          {props.selectedCount} selected
        </span>
      ) : (
        <span className="ms-auto shrink-0 text-2xs text-muted-foreground/65 tabular-nums">
          {props.count}
        </span>
      )}
    </button>
  );
}

function CollapsibleBody(props: { readonly open: boolean; readonly children: React.ReactNode }) {
  return (
    <div
      data-j3-collapsible={props.open ? "open" : "closed"}
      aria-hidden={!props.open}
      inert={!props.open}
    >
      <div data-j3-collapsible-inner="">{props.children}</div>
    </div>
  );
}

function ModelRow(props: {
  readonly item: ResolvedModelItem;
  readonly providerHint?: string;
  readonly indented?: boolean;
  readonly selected: boolean;
  readonly isFavorite: boolean;
  readonly onToggle: () => void;
  readonly onToggleFavorite: () => void;
}) {
  return (
    <div className="group/model flex h-8 min-w-0 items-center rounded-lg pe-2.5 transition-colors hover:bg-black/[0.035] dark:hover:bg-white/[0.08]">
      <button
        type="button"
        onClick={props.onToggle}
        aria-pressed={props.selected}
        className={cn(
          "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-lg pe-1 text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
          props.indented ? "ps-5" : "ps-2.5",
        )}
      >
        <span className="min-w-0 truncate text-xs font-normal text-foreground/90">
          {props.item.model.name}
        </span>
        {props.item.isFree ? (
          <span className="shrink-0 rounded-full bg-foreground/[0.06] px-1.5 py-0.5 text-2xs leading-none font-medium text-muted-foreground ring-1 ring-inset ring-foreground/[0.08]">
            Free
          </span>
        ) : null}
        {props.providerHint ? (
          <span className="ms-auto shrink-0 truncate ps-1 text-2xs text-muted-foreground/65">
            {props.providerHint}
          </span>
        ) : null}
      </button>
      <button
        type="button"
        onClick={props.onToggleFavorite}
        aria-label={
          props.isFavorite
            ? `Remove ${props.item.model.name} from favorites`
            : `Add ${props.item.model.name} to favorites`
        }
        aria-pressed={props.isFavorite}
        className={cn(
          "me-1.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none transition-opacity focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
          props.isFavorite
            ? "text-warning opacity-100"
            : "text-muted-foreground/70 opacity-0 group-hover/model:opacity-75 hover:text-foreground hover:!opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-75",
        )}
      >
        <StarIcon className={cn("size-3", props.isFavorite && "fill-current")} />
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        onClick={props.onToggle}
        className="flex shrink-0 cursor-pointer items-center justify-center outline-none"
      >
        <SelectionCircle selected={props.selected} />
      </button>
    </div>
  );
}

function SelectionCircle(props: { readonly selected: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-full transition-colors duration-150",
        props.selected
          ? "bg-foreground text-background"
          : "border border-border/80 bg-transparent group-hover/model:border-foreground/35",
      )}
    >
      {props.selected ? <CheckIcon strokeWidth={2.75} className="size-2.5" /> : null}
    </span>
  );
}
