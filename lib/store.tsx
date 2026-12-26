"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { defaultRules, defaultState, defaultTeams, TEAM_COLORS } from "./defaults";
import { fetchHouseguestPhoto } from "./photos";
import { snakeOrder, teamOnTheClock, undoLastPick } from "./scoring";
import { displayName } from "./wiki";
import { autoGate, eventStage, evictionAirTime, maxGate } from "./schedule";
import { applyWikiSeason, stableJson } from "./sync";
import { fetchSeason, type WikiSeason } from "./wiki";
import {
  FAMILY_LEAGUE_ID,
  isSupabaseConfigured,
  LEAGUES_TABLE,
  supabase,
} from "./supabase";
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type {
  DraftPick,
  Houseguest,
  HouseguestStatus,
  LeagueState,
  ScoreEvent,
  ScoringRule,
  Team,
} from "./types";

/** The one season this app tracks; syncs from Wikipedia in the background. */
const WIKI_SEASON = "Big Brother 28 (American season)";
const WIKI_SYNC_INTERVAL_MS = 5 * 60_000;

const STORAGE_KEY = "fbb:league:v1";
const noopSubscribe = () => () => {};

export type SyncStatus = "local" | "connecting" | "online" | "saving" | "error";

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

interface LeagueRow {
  state: LeagueState;
  rev: number;
}

async function readRow(sb: SupabaseClient): Promise<LeagueRow | null> {
  const { data } = await sb
    .from(LEAGUES_TABLE)
    .select("state,rev")
    .eq("id", FAMILY_LEAGUE_ID)
    .maybeSingle();
  return (data as LeagueRow) ?? null;
}

/**
 * Rebase local edits onto a newer server state after a write conflict.
 * Additive merge: the server copy wins wholesale, then local-only picks
 * (the thing that races hardest on draft night) and local-only manual
 * events are re-applied. Pick numbering is recomputed so a rebased pick
 * slots cleanly into the snake.
 */
function mergeStates(server: LeagueState, local: LeagueState): LeagueState {
  const pickIds = new Set(server.picks.map((p) => p.id));
  const pickedHgs = new Set(server.picks.map((p) => p.houseguestId));
  const extraPicks = local.picks.filter(
    (p) => !pickIds.has(p.id) && !pickedHgs.has(p.houseguestId),
  );
  let picks = server.picks;
  if (extraPicks.length > 0) {
    const teamCount = Math.max(1, server.teams.length);
    picks = [...server.picks, ...extraPicks]
      .sort((a, b) => a.overall - b.overall || a.id.localeCompare(b.id))
      .map((p, i) => ({
        ...p,
        overall: i + 1,
        round: Math.floor(i / teamCount) + 1,
      }));
  }

  const eventIds = new Set(server.events.map((e) => e.id));
  const extraEvents = local.events.filter(
    (e) => e.source !== "wiki" && !eventIds.has(e.id),
  );
  const events =
    extraEvents.length > 0 ? [...server.events, ...extraEvents] : server.events;

  // Pick'em calls are append-only (latest `at` wins per week+team), so a
  // plain union by id resolves concurrent picks correctly.
  const serverPreds = server.predictions ?? [];
  const predIds = new Set(serverPreds.map((p) => p.id));
  const extraPreds = (local.predictions ?? []).filter(
    (p) => !predIds.has(p.id),
  );
  const predictions =
    extraPreds.length > 0 ? [...serverPreds, ...extraPreds] : serverPreds;

  if (
    picks === server.picks &&
    events === server.events &&
    extraPreds.length === 0
  ) {
    return server;
  }
  return { ...server, picks, events, predictions };
}


/** A short message about the last change; `undo` returns null when it's too late. */
interface Notice {
  text: string;
  undo?: (s: LeagueState) => LeagueState | null;
}

interface StoreValue {
  state: LeagueState;
  loaded: boolean;
  // meta
  setSeasonName: (name: string) => void;
  setCurrentWeek: (week: number) => void;
  setLeagueShape: (teamCount: number, picksPerTeam: number) => void;
  // houseguests
  addHouseguests: (names: string[]) => void;
  updateHouseguest: (id: string, patch: Partial<Houseguest>) => void;
  setHouseguestStatus: (
    id: string,
    status: HouseguestStatus,
    exitWeek?: number | null,
  ) => void;
  removeHouseguest: (id: string) => void;
  /** Spoiler shield: raw entries hidden from view until they air on TV. */
  hiddenHouseguests: Houseguest[];
  setHouseguestHidden: (id: string, hidden: boolean) => void;
  setRevealed: (gate: { week: number; stage: number } | null) => void;
  // teams
  updateTeam: (id: string, patch: Partial<Team>) => void;
  // draft
  draftHouseguest: (houseguestId: string, teamId?: string) => void;
  resetDraft: () => void;
  /** Shuffle the pick order — only before the first pick is made. */
  shuffleDraftOrder: () => void;
  // rules
  addRule: (rule: Omit<ScoringRule, "id">) => void;
  updateRule: (id: string, patch: Partial<ScoringRule>) => void;
  removeRule: (id: string) => void;
  /** Every rule back to its default points (undoable). */
  restoreRulePoints: () => void;
  // events
  addEvent: (event: Omit<ScoreEvent, "id">) => void;
  removeEvent: (id: string) => void;
  // eviction pick'em
  setEvictionPick: (week: number, teamId: string, houseguestId: string) => void;
  // sync
  supabaseEnabled: boolean;
  syncStatus: SyncStatus;
  wikiSyncedAt: number | null;
  wikiError: string | null;
  // the last change's message, with its undo
  notice: Notice | null;
  undoNotice: () => void;
  dismissNotice: () => void;
  // data management
  resetAll: () => void;
}

const StoreContext = createContext<StoreValue | null>(null);

function migrate(parsed: Partial<LeagueState>): LeagueState {
  const base = defaultState();
  return {
    ...base,
    ...parsed,
    teams: parsed.teams?.length ? parsed.teams : base.teams,
    rules: parsed.rules?.length ? parsed.rules : base.rules,
    houseguests: parsed.houseguests ?? [],
    picks: parsed.picks ?? [],
    events: parsed.events ?? [],
    hidden: parsed.hidden ?? [],
    revealed: parsed.revealed ?? null,
    odds: parsed.odds ?? null,
    oddsHistory: parsed.oddsHistory ?? [],
    predictions: parsed.predictions ?? [],
  };
}

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<LeagueState>(defaultState);
  const [loaded, setLoaded] = useState(false);
  const [connected, setConnected] = useState(false);
  const [saveTry, setSaveTry] = useState(0);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("local");
  const [notice, setNotice] = useState<Notice | null>(null);
  const dismissNotice = useCallback(() => setNotice(null), []);
  const [wikiSyncedAt, setWikiSyncedAt] = useState<number | null>(null);
  const [wikiError, setWikiError] = useState<string | null>(null);
  // Coarse clock so the auto-advancing spoiler gate opens even in an idle
  // tab; ticks every 10 minutes.
  const [nowTick, setNowTick] = useState(() => Date.now());

  // JSON of the last state written-to or read-from the server, used to break
  // the realtime echo loop (don't re-save what we just received, and ignore
  // realtime events for our own writes).
  const lastSyncedJson = useRef<string | null>(null);
  const revRef = useRef(0);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateRef = useRef(state);
  // The latest Wikipedia season this tab fetched. Re-applied whenever a server
  // copy is adopted, so a slower load (or another device's older write) can't
  // roll the synced results back — every device derives the same events.
  const wikiSeasonRef = useRef<WikiSeason | null>(null);
  const withWiki = (st: LeagueState): LeagueState =>
    wikiSeasonRef.current ? applyWikiSeason(st, wikiSeasonRef.current) : st;
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 10 * 60_000);
    return () => clearInterval(id);
  }, []);

  // First client render after hydration: hydrate the local cache. SSR and the
  // hydration render see defaultState, so the markup matches; state is then
  // adjusted during render (per the React docs) instead of in an effect.
  const isClient = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (isClient && !loaded) {
    setLoaded(true);
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) setState(migrate(JSON.parse(raw)));
    } catch {
      // ignore corrupt cache
    }
  }

  // Connect to the one family league: load it (seeding the row on the very
  // first visit), then subscribe to realtime changes from other devices.
  useEffect(() => {
    if (!loaded || !supabase) return;
    const sb = supabase;
    let active = true;

    // Adopt a fresher server copy. If this tab has unsaved local edits,
    // rebase them on top instead of throwing them away; the persist effect
    // then saves the merged result against the new revision.
    const adopt = (row: LeagueRow) => {
      revRef.current = row.rev;
      const server = migrate(row.state);
      const serverJson = stableJson(server);
      const hasLocalEdits =
        lastSyncedJson.current !== null &&
        stableJson(stateRef.current) !== lastSyncedJson.current;
      lastSyncedJson.current = serverJson;
      setState(withWiki(hasLocalEdits ? mergeStates(server, stateRef.current) : server));
    };

    // A tab that slept through realtime messages (phone locked, laptop lid)
    // must re-read before its next save can clobber everyone else's edits.
    const refetch = async () => {
      const row = await readRow(sb);
      if (!active || !row?.state) return;
      if (row.rev === revRef.current) return; // already current
      adopt(row);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void refetch();
    };
    document.addEventListener("visibilitychange", onVisible);

    (async () => {
      setSyncStatus("connecting");
      let row = await readRow(sb);
      if (!row) {
        // First device ever: seed the shared row with whatever we have.
        // A same-moment race on another device is harmless — duplicates are
        // ignored and we re-read whichever seed won.
        await sb.from(LEAGUES_TABLE).upsert(
          {
            id: FAMILY_LEAGUE_ID,
            name: "Big Brother 28 Family League",
            state: stateRef.current,
          },
          { onConflict: "id", ignoreDuplicates: true },
        );
        row = await readRow(sb);
      }
      if (!active) return;
      if (!row?.state) {
        setSyncStatus("error");
        return;
      }
      revRef.current = row.rev;
      const server = migrate(row.state);
      lastSyncedJson.current = stableJson(server);
      setState(withWiki(server));

      channelRef.current = sb
        .channel("family-league")
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: LEAGUES_TABLE,
            filter: `id=eq.${FAMILY_LEAGUE_ID}`,
          },
          (payload) => {
            const incoming = payload.new as {
              state?: LeagueState;
              rev?: number;
            } | null;
            if (!incoming?.state) return;
            const rev = incoming.rev ?? 0;
            if (rev <= revRef.current) return; // our own echo / stale
            adopt({ state: incoming.state, rev });
          },
        )
        .subscribe();
      setConnected(true);
      setSyncStatus("online");
    })();

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisible);
      if (channelRef.current) sb.removeChannel(channelRef.current);
      channelRef.current = null;
    };
  }, [loaded]);

  // Background Wikipedia sync: on load and every few minutes, pull the season
  // and fold it in. applyWikiSeason is a no-op (same object) when Wikipedia
  // has nothing new, so idle polls cause no writes.
  useEffect(() => {
    if (!loaded) return;
    let stop = false;
    const run = async () => {
      try {
        const season = await fetchSeason(WIKI_SEASON);
        if (stop) return;
        if (season.cast.length > 0) {
          wikiSeasonRef.current = season;
          setState((s) => applyWikiSeason(s, season));
        }
        setWikiError(null);
        setWikiSyncedAt(Date.now());
      } catch (e) {
        if (!stop)
          setWikiError(e instanceof Error ? e.message : "Sync failed.");
      }
    };
    run();
    const timer = setInterval(run, WIKI_SYNC_INTERVAL_MS);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [loaded]);

  // Look up cast photos on the fandom wiki for houseguests that don't have
  // one yet. Only found URLs are recorded — a miss stays unset so someone
  // whose fan-wiki page appears mid-season (common right after premiere)
  // gets picked up on a later visit. One attempt per id+name per session.
  const photoAttempts = useRef(new Set<string>());
  const photoLoopRunning = useRef(false);
  useEffect(() => {
    if (!loaded) return;
    const pending = state.houseguests.filter(
      (h) => !h.photoUrl && !photoAttempts.current.has(`${h.id}|${h.name}`),
    );
    if (pending.length === 0) return;
    // Debounced so mid-rename keystrokes don't each fire a lookup. Applying
    // a result re-runs this effect, so a single-flight guard keeps exactly
    // one lookup loop alive; results are always applied (the updater is a
    // no-op if the houseguest was removed or already resolved meanwhile).
    const timer = setTimeout(async () => {
      if (photoLoopRunning.current) return;
      photoLoopRunning.current = true;
      try {
        for (const hg of pending) {
          photoAttempts.current.add(`${hg.id}|${hg.name}`);
          const url = await fetchHouseguestPhoto(hg.name);
          if (!url) continue; // no page (yet) or transient — try next visit
          setState((s) => ({
            ...s,
            houseguests: s.houseguests.map((h) =>
              h.id === hg.id && !h.photoUrl ? { ...h, photoUrl: url } : h,
            ),
          }));
        }
      } finally {
        photoLoopRunning.current = false;
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [loaded, state.houseguests]);

  // Persist: always cache locally; debounce-push to the server when online.
  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore quota errors
    }
    if (!supabase || !connected) return;
    const sb = supabase;
    const json = stableJson(state);
    // Any state change (including inbound) supersedes a pending save.
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (json === lastSyncedJson.current) return; // unchanged / inbound echo

    setSyncStatus("saving");
    saveTimer.current = setTimeout(async () => {
      // Superseded while waiting (e.g. a realtime update landed): skip —
      // the effect re-ran for the newer state and owns the save now.
      if (stableJson(stateRef.current) !== json) return;
      const myRev = revRef.current;
      const { data, error } = await sb
        .from(LEAGUES_TABLE)
        .update({
          state,
          rev: myRev + 1,
          updated_at: new Date().toISOString(),
        })
        .eq("id", FAMILY_LEAGUE_ID)
        .eq("rev", myRev)
        .select("rev");
      if (!error && data && data.length > 0) {
        revRef.current = myRev + 1;
        lastSyncedJson.current = json;
        setSyncStatus("online");
        return;
      }
      // Not saved (usually a dropped connection): try again until it is, or
      // until a newer change replaces this timer with its own save.
      const retryLater = () => {
        setSyncStatus("error");
        if (stableJson(stateRef.current) === json)
          saveTimer.current = setTimeout(() => setSaveTry((n) => n + 1), 5_000);
      };
      if (error) {
        retryLater();
        return;
      }
      // Conflict: someone saved rev+1 first. Rebase our edits onto their
      // copy; setting lastSyncedJson to the server copy makes this effect
      // re-run and save the merged result against the new revision.
      const row = await readRow(sb);
      if (!row) {
        retryLater();
        return;
      }
      revRef.current = row.rev;
      const server = migrate(row.state);
      lastSyncedJson.current = stableJson(server);
      setState(withWiki(mergeStates(server, stateRef.current)));
      setSyncStatus("online");
    }, 600);
  }, [state, loaded, connected, saveTry]);

  // Spoiler shield + gate: what consumers see. Hidden houseguests and any
  // results past the family's watched-through point are filtered out; the
  // raw state keeps everything so sync, persistence, and reveals lose
  // nothing.
  const view = useMemo<LeagueState>(() => {
    // Effective gate: the family's manual setting or the air-schedule
    // auto-advance (one day after each episode), whichever is further.
    const g = state.revealed
      ? maxGate(state.revealed, autoGate(nowTick))
      : null;
    if (state.hidden.length === 0 && !g) return state;
    const hid = new Set(state.hidden);
    let houseguests = state.houseguests.filter((h) => !hid.has(h.id));
    let events = state.events.filter((e) => !hid.has(e.houseguestId));
    if (g) {
      // The gate only hides synced results — manually logged events were
      // entered by the family, so they've been watched by definition.
      events = events.filter(
        (e) =>
          e.source !== "wiki" ||
          e.week < g.week ||
          (e.week === g.week && eventStage(e.ruleId) <= g.stage),
      );
      // An exit the family hasn't watched yet still shows as "in the house".
      houseguests = houseguests.map((h) =>
        h.exitWeek != null &&
        (h.exitWeek > g.week || (h.exitWeek === g.week && g.stage < 3))
          ? { ...h, status: "active" as const, exitWeek: null }
          : h,
      );
    }
    return {
      ...state,
      revealed: g,
      houseguests,
      events,
      currentWeek: g ? Math.min(state.currentWeek, g.week) : state.currentWeek,
    };
  }, [state, nowTick]);

  const value = useMemo<StoreValue>(() => {
    const setSeasonName = (name: string) =>
      setState((s) => ({ ...s, seasonName: name }));

    const setCurrentWeek = (week: number) =>
      setState((s) => ({ ...s, currentWeek: Math.max(1, week) }));

    const setLeagueShape = (teamCount: number, picksPerTeam: number) =>
      setState((s) => {
        const tc = Math.max(2, Math.min(8, teamCount));
        const ppt = Math.max(1, Math.min(8, picksPerTeam));
        let teams = s.teams.slice(0, tc);
        if (teams.length < tc) {
          const extra = defaultTeams(tc).slice(teams.length).map((t, i) => ({
            ...t,
            color: TEAM_COLORS[(teams.length + i) % TEAM_COLORS.length],
          }));
          teams = [...teams, ...extra];
        }
        const keptTeamIds = new Set(teams.map((t) => t.id));
        const picks = s.picks.filter((p) => keptTeamIds.has(p.teamId));
        return { ...s, teamCount: tc, picksPerTeam: ppt, teams, picks };
      });

    const addHouseguests = (names: string[]) =>
      setState((s) => {
        const cleaned = names
          .map((n) => n.trim())
          .filter((n) => n.length > 0);
        const additions: Houseguest[] = cleaned.map((name) => ({
          id: uid("hg"),
          name,
          status: "active",
          exitWeek: null,
        }));
        return { ...s, houseguests: [...s.houseguests, ...additions] };
      });

    const updateHouseguest = (id: string, patch: Partial<Houseguest>) =>
      setState((s) => ({
        ...s,
        houseguests: s.houseguests.map((h) =>
          h.id === id ? { ...h, ...patch } : h,
        ),
      }));

    const setHouseguestStatus = (
      id: string,
      status: HouseguestStatus,
      exitWeek?: number | null,
    ) =>
      setState((s) => ({
        ...s,
        houseguests: s.houseguests.map((h) =>
          h.id === id
            ? {
                ...h,
                status,
                exitWeek:
                  status === "active"
                    ? null
                    : exitWeek ?? h.exitWeek ?? s.currentWeek,
              }
            : h,
        ),
      }));

    const setRevealed = (gate: { week: number; stage: number } | null) =>
      setState((s) => ({
        ...s,
        revealed: gate
          ? {
              week: Math.max(1, Math.min(99, Math.round(gate.week))),
              stage: Math.max(0, Math.min(3, Math.round(gate.stage))),
            }
          : null,
      }));

    const setHouseguestHidden = (id: string, hidden: boolean) =>
      setState((s) => {
        // Never hide someone a team has drafted — the board math needs them.
        if (hidden && s.picks.some((p) => p.houseguestId === id)) return s;
        const next = hidden
          ? [...new Set([...s.hidden, id])]
          : s.hidden.filter((h) => h !== id);
        return { ...s, hidden: next };
      });

    const removeHouseguest = (id: string) =>
      setState((s) => ({
        ...s,
        houseguests: s.houseguests.filter((h) => h.id !== id),
        picks: s.picks.filter((p) => p.houseguestId !== id),
        events: s.events.filter((e) => e.houseguestId !== id),
      }));

    const updateTeam = (id: string, patch: Partial<Team>) =>
      setState((s) => ({
        ...s,
        teams: s.teams.map((t) => (t.id === id ? { ...t, ...patch } : t)),
      }));

    const draftHouseguest = (houseguestId: string, teamId?: string) => {
      const team = state.teams.find(
        (t) => t.id === (teamId ?? teamOnTheClock(state).teamId),
      );
      const hg = state.houseguests.find((h) => h.id === houseguestId);
      if (team && hg && !state.picks.some((p) => p.houseguestId === hg.id)) {
        setNotice({
          text: `${team.name} drafted ${displayName(hg.name)}`,
          undo: (s) => undoLastPick(s, houseguestId),
        });
      }
      setState((s) => {
        if (s.picks.some((p) => p.houseguestId === houseguestId)) return s;
        const clock = teamOnTheClock(s);
        const targetTeam = teamId ?? clock.teamId;
        if (!targetTeam) return s;
        const overall = s.picks.length + 1;
        const round = Math.floor(s.picks.length / s.teams.length) + 1;
        const pick: DraftPick = {
          id: uid("pick"),
          teamId: targetTeam,
          houseguestId,
          round,
          overall,
        };
        return { ...s, picks: [...s.picks, pick] };
      });
    };

    // A finalized draft is permanent — reset only works mid-draft.
    const resetDraft = () => {
      const picks = state.picks;
      if (picks.length >= state.teams.length * state.picksPerTeam) return;
      setState((s) => ({ ...s, picks: [] }));
      setNotice({
        text: `Cleared ${picks.length} ${picks.length === 1 ? "pick" : "picks"}`,
        undo: (s) => (s.picks.length > 0 ? null : { ...s, picks }),
      });
    };

    const shuffleDraftOrder = () =>
      setState((s) => {
        if (s.picks.length > 0) return s; // order is locked once drafting
        const teams = [...s.teams];
        for (let i = teams.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [teams[i], teams[j]] = [teams[j], teams[i]];
        }
        return { ...s, teams };
      });

    const addRule = (rule: Omit<ScoringRule, "id">) =>
      setState((s) => ({
        ...s,
        rules: [...s.rules, { ...rule, id: uid("r") }],
      }));

    const updateRule = (id: string, patch: Partial<ScoringRule>) =>
      setState((s) => ({
        ...s,
        rules: s.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)),
      }));

    const restoreRulePoints = () => {
      const pointsIn = (rules: ScoringRule[]) =>
        new Map(rules.map((r) => [r.id, r.points]));
      const apply = (points: Map<string, number>) => (s: LeagueState) => ({
        ...s,
        rules: s.rules.map((r) => ({
          ...r,
          points: points.get(r.id) ?? r.points,
        })),
      });
      setState(apply(pointsIn(defaultRules())));
      setNotice({
        text: "Default points restored",
        undo: apply(pointsIn(state.rules)),
      });
    };

    const removeRule = (id: string) =>
      setState((s) => ({
        ...s,
        rules: s.rules.filter((r) => r.id !== id),
        events: s.events.filter((e) => e.ruleId !== id),
      }));

    const addEvent = (event: Omit<ScoreEvent, "id">) =>
      setState((s) => ({
        ...s,
        events: [...s.events, { ...event, id: uid("ev") }],
      }));

    const removeEvent = (id: string) =>
      setState((s) => ({
        ...s,
        events: s.events.filter((e) => e.id !== id),
      }));

    const setEvictionPick = (
      week: number,
      teamId: string,
      houseguestId: string,
    ) =>
      setState((s) => {
        // Locked once the live eviction episode starts airing — no
        // after-the-fact calls, even from a stale tab.
        const lockAt = evictionAirTime(week);
        if (lockAt !== null && Date.now() >= lockAt) return s;
        if (!s.teams.some((t) => t.id === teamId)) return s;
        if (!s.houseguests.some((h) => h.id === houseguestId)) return s;
        return {
          ...s,
          predictions: [
            ...(s.predictions ?? []),
            { id: uid("ep"), week, teamId, houseguestId, at: Date.now() },
          ],
        };
      });

    const undoNotice = () => {
      const next = notice?.undo?.(state);
      if (next) setState(next);
      setNotice(
        next ? null : { text: "Too late to undo: the draft has moved on" },
      );
    };

    const resetAll = () => setState(defaultState());

    const hid = new Set(state.hidden);
    return {
      state: view,
      loaded,
      setSeasonName,
      setCurrentWeek,
      setLeagueShape,
      addHouseguests,
      updateHouseguest,
      setHouseguestStatus,
      removeHouseguest,
      hiddenHouseguests: state.houseguests.filter((h) => hid.has(h.id)),
      setHouseguestHidden,
      setRevealed,
      updateTeam,
      draftHouseguest,
      resetDraft,
      shuffleDraftOrder,
      addRule,
      updateRule,
      removeRule,
      restoreRulePoints,
      addEvent,
      removeEvent,
      setEvictionPick,
      supabaseEnabled: isSupabaseConfigured,
      syncStatus,
      wikiSyncedAt,
      wikiError,
      notice,
      undoNotice,
      dismissNotice,
      resetAll,
    };
  }, [state, view, loaded, syncStatus, wikiSyncedAt, wikiError, notice, dismissNotice]);

  return (
    <StoreContext.Provider value={value}>{children}</StoreContext.Provider>
  );
}

export function useStore(): StoreValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used within StoreProvider");
  return ctx;
}

export { snakeOrder };
