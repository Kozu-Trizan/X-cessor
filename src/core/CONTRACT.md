# Architecture module contract

Each CPU lives in `src/core/<id>/index.js` and default-exports nothing; it **named-exports**
one object (`I8085` / `I8086`) with this shape. Pure ES modules, no DOM, no Node APIs,
no dependencies — the same code runs in Electron, the browser and `node --test`.

```js
export const I8086 = {
  id: '8086',
  title: 'Intel 8086',
  addressSpace: 1 << 20,            // bytes of memory (8085: 65536)
  portSpace: 65536,                 // number of I/O ports (8085: 256)
  defaultOrigin: 0x0100,            // default start offset shown in the "Start address" box
  defaultSegment: 0x0700,           // 8086 only: load segment (CS=DS=ES=SS)
  formatAddress(phys) -> string,    // 8086: "0700:0100", 8085: "8000"
  assemble(source, { origin, segment }) -> AssembleResult,
  disassemble(read, addr, count) -> [{ addr, len, bytes: number[], text }],
  // read(physAddr) -> byte. addr is a physical address. Never throws; unknown
  // opcodes become { len: 1, text: 'DB 0xxH' }.
  createMachine() -> Machine,
  instructionSet: InstructionDoc[],  // for the reference palette (see below)
  samples: [{ id, title, origin, notes, source, data: [{ addr, value }] }],
};
```

## AssembleResult

```js
{
  errors:   [{ line, message }],   // line is 1-based source line
  warnings: [{ line, message }],
  chunks:   [{ addr, bytes: number[] }], // physical address + contiguous bytes
  listing:  [{ line, addr, bytes: number[], source }],
            // one entry per source line that emits bytes or defines a label/statement;
            // addr = physical address (null for lines with no address, e.g. comments/EQU)
  symbols:  [{ name, value, kind }],     // kind: 'label' | 'var' | 'equ'
  entry:    number,                // physical address where execution starts
  size:     number,                // total bytes emitted
  // 8086 only:
  segment:  number, entryIP: number,
}
```
Errors never throw; an assembly with `errors.length > 0` may still contain partial data.
Lines are matched case-insensitively. Comments start with `;`.

## Machine

```js
machine.memory              // Uint8Array(addressSpace) — UI reads/writes it directly
machine.reset()             // registers/flags/counters to power-on state, memory untouched,
                            // ports cleared, console/input buffers cleared
machine.load(result)        // write result.chunks into memory, set PC (and 8086 segments/SP)
                            // for result.entry; does NOT clear other memory
machine.step() -> { status, cycles, message? }
   // status: 'ok' | 'halted' | 'error' | 'input' | 'breakpoint'
   //  'halted'     — HLT / program terminated (INT 20h, INT 21h/4Ch). Further step() calls
   //                 return 'halted' again without executing.
   //  'error'      — illegal opcode etc.; message explains. PC is left at the instruction.
   //  'input'      — instruction needs console input that is not buffered yet; nothing was
   //                 executed, PC unchanged. UI calls pushInput() then step() again.
   //  'breakpoint' — INT 3 executed (8086 only). Execution can continue.
   // cycles: clock cycles (T-states) used by this instruction
machine.pc                  // getter: physical address of next instruction
machine.halted              // boolean
machine.stats               // { cycles, instructions } (8085 adds mcycles)
machine.getState()          // plain object of register values, e.g.
                            // 8086: { AX,BX,CX,DX,SI,DI,BP,SP,CS,DS,ES,SS,IP,FLAGS }
machine.setRegister(name, value)  // any key of getState() (8086 also AH/AL/BH/.. halves)
machine.flags()             // [{ name:'CF', label:'C', value:0|1, title:'Carry' }, ...]
machine.setFlag(name, bit)
machine.stackTop()          // physical address of stack top (SS:SP / SP)
machine.nextAfterCall()     // if instruction at pc is CALL/INT/RST (and 8086 string REP / LOOP),
                            // physical address of the following instruction, else null
                            // (used for "step over")
machine.outPorts            // Uint8Array(portSpace) last value written by OUT (8086: byte view)
machine.inPorts             // Uint8Array(portSpace) value returned by IN
machine.onOut = (port, value, width) => {}   // set by UI, called on every OUT
machine.onConsole = (text) => {}             // 8086: INT 21h / INT 10h text output
machine.pushInput(charCode) // 8086: queue a keyboard character for INT 21h/16h reads
```

## InstructionDoc

```js
{ group: 'Data Transfer', mnemonic: 'MOV', syntax: 'MOV dest, src',
  template: 'MOV AX, BX',           // inserted into the editor
  desc: 'Copy src to dest.', flags: 'none' | 'O S Z A P C' ..., cycles: '2 (reg,reg) / 8+EA (reg,mem)' }
```
One entry per mnemonic (not per opcode). Group names, 8086:
`Data Transfer`, `Arithmetic`, `Logical`, `Shift & Rotate`, `String`, `Control Transfer`,
`Processor Control`.
