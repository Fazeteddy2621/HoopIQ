import { fgm, fga, points, reb, pct, type StatLine } from './stats.ts';
import { formatMinutes } from './minutes.ts';
import { TURNOVER_TYPES, TURNOVER_LABELS } from './events.ts';
import type { GameStats, PlayerSeason, TeamSeason } from './season.ts';

export type CsvCell = string | number | null | undefined;

/**
 * RFC 4180 CSV. Cells that a spreadsheet would treat as a formula (=, +, -, @, tab, CR)
 * are prefixed with an apostrophe so an exported note can never execute in Excel/Numbers.
 * Numbers are written as numbers (negative values are safe).
 */
export function toCsv(rows: readonly (readonly CsvCell[])[]): string {
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

function cell(v: CsvCell): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  let s = v;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const pctCell = (made: number, att: number) => {
  const p = pct(made, att);
  return p === null ? '' : Math.round(p * 1000) / 10;
};
const round1 = (n: number) => Math.round(n * 10) / 10;

const LINE_HEAD = ['PTS', 'FGM', 'FGA', 'FG%', '2PM', '2PA', '3PM', '3PA', '3P%', 'FTM', 'FTA', 'FT%', 'OREB', 'DREB', 'REB', 'AST', 'STL', 'BLK', 'TO', 'PF'];
function lineCells(l: StatLine): CsvCell[] {
  return [points(l), fgm(l), fga(l), pctCell(fgm(l), fga(l)), l.fg2m, l.fg2a, l.fg3m, l.fg3a, pctCell(l.fg3m, l.fg3a),
    l.ftm, l.fta, pctCell(l.ftm, l.fta), l.oreb, l.dreb, reb(l), l.ast, l.stl, l.blk, l.tov, l.pf];
}

export interface PlayerInfo { firstName: string; lastName: string; jerseyNumber: string }
type Names = (playerId: string) => PlayerInfo | undefined;
const nameOf = (names: Names, id: string) => {
  const p = names(id);
  return p ? [p.jerseyNumber, `${p.firstName} ${p.lastName}`] : ['', 'Unknown player'];
};

/** Season player totals + per-game averages, one row per player. Percentages from season makes/attempts. */
export function seasonStatsCsv(season: TeamSeason, names: Names): string {
  const rows: CsvCell[][] = [['#', 'Player', 'GP', 'GS', 'MIN', 'MPG', ...LINE_HEAD, 'PPG', 'RPG', 'APG', 'SPG', 'BPG', 'TOPG']];
  for (const p of season.players) {
    rows.push([...nameOf(names, p.playerId), p.games, p.starts, formatMinutes(p.minutesMs), round1(p.perGame.min), ...lineCells(p.totals),
      round1(p.perGame.pts), round1(p.perGame.reb), round1(p.perGame.ast), round1(p.perGame.stl), round1(p.perGame.blk), round1(p.perGame.tov)]);
  }
  rows.push(['', 'Team (unattributed)', '', '', '', '', ...lineCells(season.unattributed)]);
  rows.push(['', 'Team totals', season.games.length, '', '', '', ...lineCells(season.team.totals)]);
  return toCsv(rows);
}

/** One game's box score. */
export function boxScoreCsv(g: GameStats, names: Names): string {
  const rows: CsvCell[][] = [['#', 'Player', 'Starter', 'MIN', ...LINE_HEAD]];
  for (const p of g.players) rows.push([...nameOf(names, p.playerId), p.starter ? 'Y' : '', formatMinutes(p.minutesMs), ...lineCells(p.line)]);
  rows.push(['', 'Team (unattributed)', '', '', ...lineCells(g.unattributed)]);
  rows.push(['', 'Totals', '', '', ...lineCells(g.team)]);
  rows.push([]);
  rows.push(['Final score', '', '', '', g.ourScore, `Opponent ${g.oppScore}`]);
  return toCsv(rows);
}

/** A player's game-by-game log. */
export function gameLogCsv(p: PlayerSeason): string {
  const rows: CsvCell[][] = [['Date', 'Opponent', 'Result', 'Score', 'Starter', 'MIN', ...LINE_HEAD]];
  for (const e of p.gameLog) {
    rows.push([e.scheduledAt.slice(0, 10), `${e.homeAway === 'away' ? '@ ' : 'vs '}${e.opponent}`, e.result, `${e.ourScore}-${e.oppScore}`,
      e.starter ? 'Y' : '', formatMinutes(e.minutesMs), ...lineCells(e.line)]);
  }
  rows.push(['Season', '', '', '', String(p.starts), formatMinutes(p.minutesMs), ...lineCells(p.totals)]);
  return toCsv(rows);
}

/** Season turnovers by type. */
export function turnoverCsv(season: TeamSeason, names: Names): string {
  const head = ['#', 'Player', ...TURNOVER_TYPES.map((t) => TURNOVER_LABELS[t]), 'Total'];
  const rows: CsvCell[][] = [head];
  for (const p of season.players) rows.push([...nameOf(names, p.playerId), ...TURNOVER_TYPES.map((t) => p.totals.tovByType[t]), p.totals.tov]);
  rows.push(['', 'Team (unattributed)', ...TURNOVER_TYPES.map((t) => season.unattributed.tovByType[t]), season.unattributed.tov]);
  rows.push(['', 'Team total', ...TURNOVER_TYPES.map((t) => season.team.totals.tovByType[t]), season.team.totals.tov]);
  return toCsv(rows);
}

export interface NoteRow {
  noteDate: string;
  category: string;
  body: string;
  player?: string | null;
  game?: string | null;
}

export function notesCsv(notes: readonly NoteRow[]): string {
  return toCsv([['Date', 'Category', 'Player', 'Game', 'Note'], ...notes.map((n) => [n.noteDate, n.category, n.player ?? '', n.game ?? '', n.body])]);
}
