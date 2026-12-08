import { assemble8085 } from './assembler.js';
import { disassemble8085 } from './disasm.js';
import { Machine8085 } from './cpu.js';
import { INSTRUCTIONS_8085 } from './docs.js';
import { SAMPLES_8085 } from './samples.js';
import { hex } from './isa.js';

export const I8085 = {
  id: '8085',
  title: 'Intel 8085',
  addressSpace: 0x10000,
  portSpace: 256,
  defaultOrigin: 0x8000,
  formatAddress: (a) => hex(a & 0xffff, 4),
  assemble: (source, opts = {}) => assemble8085(source, opts),
  disassemble: disassemble8085,
  createMachine: () => new Machine8085(),
  instructionSet: INSTRUCTIONS_8085,
  samples: SAMPLES_8085,
};
