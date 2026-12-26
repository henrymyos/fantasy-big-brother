import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultState } from "../lib/defaults";
import { applyWikiSeason, stableJson } from "../lib/sync";
import type { LeagueState } from "../lib/types";
import type { WikiSeason } from "../lib/wiki";

/** What Postgres hands back for a saved jsonb value: keys by length, then by letter. */
const fromJsonb = <T>(value: T): T =>
  JSON.parse(
    JSON.stringify(value, (_, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(
            Object.entries(v).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)),
          )
        : v,
    ),
  );

const season = {
  winner: "Ann Lee",
  runnerUp: "Bob Ray",
  americasFavorite: null,
  cast: [
    { name: "Ann Lee", status: "winner", day: null },
    { name: "Bob Ray", status: "runnerup", day: null },
    { name: "Cy Dunn", status: "evicted", day: 17 },
  ],
  hohWins: [{ name: "Ann Lee", week: 1 }],
  vetoWins: [{ name: "Bob Ray", week: 2 }],
  otherCompWins: [],
  jurySize: 7,
} as unknown as WikiSeason;

test("a league read back from the database gives nothing to save", () => {
  const saved = applyWikiSeason(defaultState(), season);
  assert.ok(saved.events.length > 0);
  const read = fromJsonb<LeagueState>(saved);
  assert.notEqual(JSON.stringify(read), JSON.stringify(saved)); // why plain JSON can't tell
  assert.equal(stableJson(read), stableJson(saved));
  assert.equal(applyWikiSeason(read, season), read); // the same object: no change, no save
});

test("a real change is still seen, and so is the order of a list", () => {
  const saved = applyWikiSeason(defaultState(), season);
  const more = { ...season, vetoWins: [...season.vetoWins, { name: "Ann Lee", week: 3 }] };
  assert.notEqual(applyWikiSeason(fromJsonb(saved), more), saved);
  assert.equal(applyWikiSeason(fromJsonb(saved), more).events.length, saved.events.length + 1);
  assert.notEqual(stableJson([1, 2]), stableJson([2, 1]));
});
