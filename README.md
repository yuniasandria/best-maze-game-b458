# Emberdeep — Lantern Maze

Carry the lantern down three depths of stone. Gather the ember keys, keep the
oil burning, dodge the sentries, and find the glowing gate before the dark
closes in.

## How to play

Open `game/index.html` in a desktop browser — no network, no build step,
every stone and note is drawn and sung by the page itself.

- **Move** with the arrow keys or WASD, or **click** a corridor you have
  explored and the keeper pathfinds there.
- The **EXIT gate** opens only when you hold every ember key of the depth.
- Your **map fills in** as the lantern explores; the ledger tracks depth,
  time, moves, keys, star shards, score and lantern oil.
- **Sentries** patrol the dark: get caught and you spill oil and wake at the
  shrine. **Oil flasks** refill the lantern; star shards are worth the detour.
- Three depths, each larger and darker than the last. Your best escape time
  is remembered. **P** pauses, **R** restarts the depth, **M** mutes.

## Layout

- `game/index.html` — the whole game: seeded perfect-maze generation with
  braiding, fog-of-war lantern light, BFS pathfinding, patrolling sentries,
  particles, and a WebAudio synth. Zero external references.
- `gen-screenshots.ts` — deterministic renderer that draws the four
  screenshots in `screenshots/` with the game's own maze generator and
  palette, through a small pure-TypeScript PNG encoder.
- `main.ts` — hands the game in: copies `game/` and `screenshots/` to the
  output directory and writes `dossier.json` via `vendor/makefun-game.ts`.
- `vendor/makefun-game.ts` — the make.fun kit library, unchanged.

## License

MIT — see `LICENSE`.
