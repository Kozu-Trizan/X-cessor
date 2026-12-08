// Intel 8086 architecture module (see src/core/CONTRACT.md).
import { assemble } from './assembler.js';
import { disassemble } from './disasm.js';
import { Cpu8086 } from './cpu.js';
import { instructionSet } from './isa-docs.js';
import { samples } from './samples.js';

const DEFAULT_SEGMENT = 0x0700;
// Segment used to show addresses as seg:off and to turn relative jumps into offsets when the
// caller does not pass one: the segment of the most recent assemble() call.
let lastSegment = DEFAULT_SEGMENT;
const h4 = (v) => (v & 0xffff).toString(16).toUpperCase().padStart(4, '0');

export const I8086 = {
  id: '8086',
  title: 'Intel 8086',
  addressSpace: 1 << 20,
  portSpace: 65536,
  defaultOrigin: 0x0100,
  defaultSegment: DEFAULT_SEGMENT,

  // Physical address -> "ssss:oooo" relative to the current load segment when it fits,
  // otherwise the normalized form (phys >> 4):(phys & 0Fh).
  formatAddress(phys, segment = lastSegment) {
    const p = phys & 0xfffff;
    const off = p - segment * 16;
    if (off >= 0 && off <= 0xffff) return `${h4(segment)}:${h4(off)}`;
    return `${h4(p >> 4)}:${h4(p & 0xf)}`;
  },

  assemble(source, options = {}) {
    const r = assemble(source, {
      origin: options.origin ?? 0x0100,
      segment: options.segment ?? DEFAULT_SEGMENT,
    });
    lastSegment = r.segment;
    return r;
  },

  // Optional 4th argument: the code segment (CS) used to print jump targets as offsets.
  disassemble(read, addr, count, segment = lastSegment) {
    return disassemble(read, addr, count, segment);
  },

  createMachine() { return new Cpu8086(); },

  instructionSet,
  samples,
};
