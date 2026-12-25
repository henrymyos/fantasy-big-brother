"use client";

import { useState } from "react";
import Link from "next/link";
import { useStore } from "@/lib/store";
import { CastList } from "./CastList";
import { computeStandings, standingsByWeek } from "@/lib/scoring";
import { simulateSeasonCached } from "@/lib/simulate";
import { readView, saveView } from "@/lib/view";
import { displayName } from "@/lib/wiki";
import { DraftReport } from "./DraftReport";
import { EvictionPickem } from "./EvictionPickem";
import { HouseguestCard } from "./HouseguestCard";
import { LeagueChat } from "./LeagueChat";
import { OddsHistory } from "./OddsHistory";
import { RevealBanner } from "./RevealBanner";
import { SeasonStats } from "./SeasonStats";
import { StandingsChart } from "./StandingsChart";
import { WeeklyReview } from "./WeeklyReview";
import { WinnerOdds } from "./WinnerOdds";
import { Avatar, Card, EmptyState, SectionTitle } from "./ui";

const MEDALS = ["🥇", "🥈", "🥉", "💩"];

export function StandingsPanel() {
  const { state } = useStore();
  const [openHg, setOpenHg] = useState<string | null>(null);
  const [deepDive, setDeepDive] = useState(
    () => readView("deepDive") === "open",
  );
  const standings = computeStandings(state);
  const leader = standings[0];
  const champ = state.houseguests.find((h) => h.status === "winner");

  const winSim = simulateSeasonCached(state);
  // Projected season total per houseguest; once the season is decided the
  // sim retires and banked points are the projection.
  const projFor = (hgId: string, banked: number): number =>
    winSim ? winSim.hgExpected[hgId] ?? 0 : banked;
  const anyDrafted = state.picks.length > 0;
  const anyScored = anyDrafted && state.events.length > 0;
  const weekly = anyScored ? standingsByWeek(state) : null;

  return (
    <div className="grid lg:grid-cols-[1fr_330px] gap-5 items-start">
      <div className="space-y-5 min-w-0">
      <RevealBanner />
      {champ && leader && (
        <Card className="border-yellow-400/40 bg-gradient-to-r from-yellow-400/10 to-transparent">
          <div className="flex items-center gap-4">
            <div className="text-4xl" aria-hidden>🏆</div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-yellow-300/90">
                Season over
              </p>
              <p className="text-xl font-bold">
                {leader.team.name} wins the league
                <span className="text-[var(--muted)] font-normal text-base">
                  {" "}· {leader.points} pts
                  {standings[1] ? ` · ${leader.points - standings[1].points} ahead of ${standings[1].team.name}` : ""}
                </span>
              </p>
              <p className="text-sm text-[var(--muted)] mt-0.5">
                👑 {champ.name} won Big Brother — drafted by{" "}
                {state.teams.find(
                  (t) =>
                    t.id ===
                    state.picks.find((p) => p.houseguestId === champ.id)
                      ?.teamId,
                )?.name ?? "nobody"}
              </p>
              <Link
                href="/awards"
                className="sm:hidden inline-flex items-center min-h-11 text-sm font-semibold text-yellow-300"
              >
                Final awards →
              </Link>
            </div>
            <Link
              href="/awards"
              className="shrink-0 text-sm font-semibold text-yellow-300 hover:underline hidden sm:block"
            >
              Final awards →
            </Link>
          </div>
        </Card>
      )}

      <Card>
        <SectionTitle
          title="Standings"
          subtitle="Team totals add up every point their drafted houseguests earn."
        />
        {!anyDrafted ? (
          <EmptyState>
            Run the draft to see standings come to life.
          </EmptyState>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {standings.map((s, i) => (
              <div key={s.team.id}>
                <div className="text-center text-2xl leading-none mb-1.5" aria-hidden>
                  {MEDALS[i] ?? ""}
                </div>
                <div
                  className="rounded-xl bg-[var(--surface-2)] overflow-hidden"
                  style={{ borderTop: `3px solid ${s.team.color}` }}
                >
                <div className="px-1 pt-1.5 pb-1 text-center">
                  <p className="text-sm font-bold break-words underline underline-offset-2">
                    {s.team.name}
                  </p>
                  <p className="text-lg font-bold font-mono tabular-nums leading-tight">
                    {s.points}
                  </p>
                  <p
                    className="text-[9px] text-[var(--muted)]"
                    title="Points now · projected season total for the whole roster"
                  >
                    pts · proj{" "}
                    {s.houseguests.reduce(
                      (sum, hs) => sum + projFor(hs.houseguest.id, hs.points),
                      0,
                    )}
                  </p>
                  {winSim && (
                    <p
                      className="text-[10px] font-semibold text-accent mt-0.5"
                      title="Chance to win the league — simulated from current points, Kalshi odds, and comp-win projections"
                    >
                      {winSim.teamPct[s.team.id] ?? 0}% to win
                    </p>
                  )}
                </div>
                <ul className="px-1 pb-1.5 space-y-0.5">
                  {s.houseguests.map((hs) => {
                    const out = hs.houseguest.status === "evicted";
                    return (
                      <li key={hs.houseguest.id}>
                        <button
                          onClick={() => setOpenHg(hs.houseguest.id)}
                          className="w-full flex items-center gap-1.5 rounded-md px-1 py-1 pointer-coarse:min-h-11 hover:bg-[var(--surface)] transition cursor-pointer text-left"
                          title={`View ${hs.houseguest.name}'s season`}
                        >
                          <Avatar
                            name={hs.houseguest.name}
                            src={hs.houseguest.photoUrl}
                            active={!out}
                            size={22}
                          />
                          <span
                            className={`flex-1 min-w-0 break-words leading-tight text-sm font-medium ${
                              out ? "line-through text-red-400" : ""
                            }`}
                          >
                            {displayName(hs.houseguest.name)}
                          </span>
                          <span
                            className="text-[10px] font-mono tabular-nums shrink-0"
                            title={`${hs.points} pts now, projected ${projFor(hs.houseguest.id, hs.points)} by season's end`}
                          >
                            {hs.points}
                            <span className="text-[var(--muted)]">
                              {" "}
                              · {projFor(hs.houseguest.id, hs.points)}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                  {s.houseguests.length === 0 && (
                    <li className="text-xs text-[var(--muted)] px-1">
                      No picks yet.
                    </li>
                  )}
                </ul>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <EvictionPickem />
      <WeeklyReview />
      <WinnerOdds />

      {/* The occasional-reading half of the page, tucked behind a toggle so
          the daily check-in stays short. */}
      <button
        type="button"
        onClick={() => {
          setDeepDive(!deepDive);
          saveView("deepDive", deepDive ? "closed" : "open");
        }}
        className="w-full flex items-center gap-3 py-1 pointer-coarse:min-h-11 text-sm font-semibold text-[var(--muted)] hover:text-foreground transition cursor-pointer"
        aria-expanded={deepDive}
      >
        <span className="flex-1 h-px bg-[var(--border)]" aria-hidden />
        📊 Season deep dive
        <span className="text-xs" aria-hidden>
          {deepDive ? "▲" : "▼"}
        </span>
        <span className="flex-1 h-px bg-[var(--border)]" aria-hidden />
      </button>

      <div className={deepDive ? "space-y-5" : "hidden"}>
        {weekly && (
          <Card>
            <SectionTitle
              title="The race"
              subtitle="Cumulative team points, week by week."
            />
            <StandingsChart data={weekly} />
          </Card>
        )}
        <OddsHistory />
        <SeasonStats />
        <CastList />
        <DraftReport />
        <Link
          href="/awards"
          className="card p-4 flex items-center gap-3 hover:brightness-125 transition"
        >
          <span className="text-2xl" aria-hidden>
            🏅
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-semibold">Season awards</span>
            <span className="block text-xs text-[var(--muted)]">
              {champ
                ? "The trophy room — every award, final."
                : "The trophy room — leaders now, declared for good on finale night."}
            </span>
          </span>
          <span className="text-[var(--muted)]" aria-hidden>
            →
          </span>
        </Link>
      </div>
      </div>

      <LeagueChat />

      {openHg && (
        <HouseguestCard houseguestId={openHg} onClose={() => setOpenHg(null)} />
      )}
    </div>
  );
}
