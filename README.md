# Microlab — 8085 & 8086 microprocessor simulator

A modern, cross-platform replacement for the classic “Microprocessor 8085 Simulator Software Kit”,
extended with a full Intel 8086. It runs as a desktop app on Linux, Windows and macOS (Electron),
and also runs in any modern browser from `app/index.html`.

## Run it

```bash
npm install        # once
npm start          # build + launch the desktop app
```

Other scripts:

| Command | What it does |
| --- | --- |
| `npm test` | CPU/assembler test suites (8085 + 8086) |
| `npm run test:ui` | Headless UI smoke test in Chromium (screenshots → `build/screens/`) |
| `npm run dist:linux` | AppImage + .deb in `release/` (needs `npm i -D electron-builder`) |
| `npm run dist:win` / `dist:mac` | Windows installer / macOS dmg |

No install needed for the browser version: run `npm run build` once, then open `app/index.html`.

## Features

Everything the legacy kit had, plus more:

| Legacy kit | Microlab |
| --- | --- |
| Code editor, Ln/Col | Syntax-highlighted editor, live error checking as you type, auto-indent, `Ctrl+/` comments, code formatter, adjustable font size |
| Starting address | Start address (8085) · load segment:offset (8086) |
| Comments box | **Notes** tab, saved with the project |
| User Data Grid | **Data** tab: address/value pairs loaded before each run, with a live **Now** column so results are easy to check; bulk “Enter bytes…” |
| Hex Code Grid | **Hex code** tab: address · bytes · instruction, current instruction highlighted, click to jump to source, breakpoints |
| Registers A B C D E H L M SP PC, flags S Z AC P CY | Same, editable by clicking; changed values highlighted after each step; stack preview. 8086: AX–DX (H/L), SI DI BP SP, CS DS ES SS IP, flags O D I T S Z A P C |
| T-states · M-cycles · time of execution | Same (cycle-exact per Intel datasheets, including taken/not-taken branches) |
| Output ports 00–03 + one 7-segment digit, Active-Low | **I/O** tab: four output ports (configurable numbers) with 7-segment displays (raw segments or hex) and LEDs, active-low option; input ports with DIP switches; 8085 TRAP/RST 7.5/6.5/5.5/INTR buttons, SID/SOD |
| Hex Builder (assemble) | **Assemble** `Ctrl+B` — two-pass assembler with clear error messages and “did you mean …?” hints |
| Mnemonic Builder | **Tools → Mnemonic builder**: machine code from the data grid, memory or pasted bytes → assembly (with generated labels) |
| Clock frequency + real-time execution | **Clock** chip / `Ctrl+K`: real-time pacing at any frequency (10 Hz … 1 GHz) or max speed |
| Start F5 · Step into F8 · Stop · Pause | Run/Continue `F5`, Step `F8`, **Step over** `F10`, Pause `F6`, Stop `Shift+F5`, **breakpoints** `F9`/gutter click |
| File: New/Open/Save/Save As/Print/Exit, save prompt | Same, plus export `.asm`, `.lst` listing and Intel HEX; projects saved as `.mlab` (JSON); work is autosaved between sessions |
| Help → 6 sample programs | 10 × 8085 samples (incl. the 6 classics) + 8086 samples |
| — | **Memory** tab: full hex/ASCII view (64 KB / 1 MB), follow PC/SP/HL, click to edit |
| — | **Console** (8086): INT 21h / INT 10h text output and keyboard input |
| — | Instruction reference with search, flags, bytes and timings; double-click to insert |
| — | Number converter (hex/dec/bin/oct/signed/ASCII/BCD) |
| — | Light and dark themes |

### Assembler notes

* **8085**: Intel syntax. Operands may be separated by commas *or* spaces (`MVI C 0Ah` works, as in the
  old kit). Numbers: `0FFh`, `0x1F`, `$1F`, `1010b`, `17q`, `'A'`, decimal. Directives `ORG DB DW DS EQU END`,
  expressions with `+ - * / MOD AND OR XOR SHL SHR HIGH LOW $`.
  `RST n` with no handler loaded at its vector stops the program (“return to monitor”), like a trainer kit.
* **8086**: MASM/emu8086 style — `.MODEL/.DATA/.CODE`, `ORG 100h`, `DB/DW/DD/DUP`, `EQU`, `PROC/ENDP`,
  `BYTE PTR/WORD PTR`, `OFFSET`, `@DATA`, segment overrides. The program is loaded COM-style into one
  segment (default `0700:0100`). DOS/BIOS services `INT 21h` (01 02 06 07 08 09 0A 2A 2C 4C),
  `INT 10h` (0E) and `INT 16h` are emulated when the program has not installed its own vector.

## Project layout

```
src/core/i8085/   8085 assembler, CPU, disassembler, instruction docs, samples
src/core/i8086/   8086 assembler, CPU, disassembler, instruction docs, samples
src/ui/           UI (vanilla JS, no framework) — bundled to app/app.js by esbuild
app/              index.html, styles.css, icon — the loadable app
electron/         desktop shell (main + preload bridge)
test/             node:test suites for both cores
scripts/          build + UI smoke test
```

The CPU cores are dependency-free ES modules with the same interface (see `src/core/CONTRACT.md`).
