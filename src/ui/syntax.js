import { escapeHtml } from './dom.js';

const words = (s) => new Set(s.trim().split(/\s+/));

export const SYNTAX = {
  '8085': {
    mnemonics: words(`MOV MVI LXI LDA STA LHLD SHLD LDAX STAX XCHG IN OUT ADD ADI ADC ACI SUB SUI SBB SBI INR DCR INX DCX DAD DAA
      ANA ANI ORA ORI XRA XRI CMP CPI RLC RRC RAL RAR CMA CMC STC JMP JZ JNZ JC JNC JP JM JPE JPO CALL CZ CNZ CC CNC CP CM CPE CPO
      RET RZ RNZ RC RNC RP RM RPE RPO PCHL RST PUSH POP XTHL SPHL EI DI RIM SIM NOP HLT`),
    registers: words('A B C D E H L M SP PSW'),
    directives: words('ORG DB DW DS EQU SET END DEFB DEFW DEFS .ORG .DB .DW .DS CPU TITLE NAME'),
  },
  '8086': {
    mnemonics: words(`AAA AAD AAM AAS ADC ADD AND CALL CBW CLC CLD CLI CMC CMP CMPS CMPSB CMPSW CWD DAA DAS DEC DIV ESC HLT IDIV IMUL IN INC
      INT INTO IRET JA JAE JB JBE JC JCXZ JE JG JGE JL JLE JMP JNA JNAE JNB JNBE JNC JNE JNG JNGE JNL JNLE JNO JNP JNS JNZ JO JP JPE JPO JS JZ
      LAHF LDS LEA LES LOCK LODS LODSB LODSW LOOP LOOPE LOOPNE LOOPNZ LOOPZ MOV MOVS MOVSB MOVSW MUL NEG NOP NOT OR OUT POP POPF PUSH PUSHF
      RCL RCR REP REPE REPNE REPNZ REPZ RET RETF RETN ROL ROR SAHF SAL SAR SBB SCAS SCASB SCASW SHL SHR STC STD STI STOS STOSB STOSW SUB TEST
      WAIT XCHG XLAT XLATB XOR`),
    registers: words('AX BX CX DX AH AL BH BL CH CL DH DL SI DI BP SP CS DS ES SS IP'),
    directives: words(`ORG DB DW DD DUP EQU END PROC ENDP SEGMENT ENDS ASSUME .MODEL .CODE .DATA .STACK .8086 SMALL TINY MEDIUM LARGE COMPACT HUGE
      PTR BYTE WORD DWORD FAR NEAR SHORT OFFSET SEG TITLE PAGE @DATA @CODE MOD HIGH LOW LENGTH SIZE`),
  },
};

const NUM = /^(0x[0-9a-f]+|\$[0-9a-f]+|[0-9][0-9a-f]*h|[01]+b|[0-7]+[oq]|[0-9]+d?)$/i;

/**
 * Highlight one line of assembly into HTML.
 */
export function highlightLine(line, arch, bad) {
  if (bad) {
    const lead = /^\s*/.exec(line)[0];
    const body = line.slice(lead.length);
    const ci = body.indexOf(';');
    const code = ci >= 0 ? body.slice(0, ci).replace(/\s+$/, '') : body;
    const rest = body.slice(code.length);
    return escapeHtml(lead) + `<span class="t-bad">${highlightLine(code, arch) || '&nbsp;'}</span>` + highlightLine(rest, arch);
  }
  const syn = SYNTAX[arch];
  let out = '';
  let i = 0;
  let sawMnemonic = false;
  const n = line.length;
  while (i < n) {
    const c = line[i];
    if (c === ';') {
      out += `<span class="t-com">${escapeHtml(line.slice(i))}</span>`;
      break;
    }
    if (c === "'" || c === '"') {
      let j = line.indexOf(c, i + 1);
      if (j < 0) j = n - 1;
      out += `<span class="t-str">${escapeHtml(line.slice(i, j + 1))}</span>`;
      i = j + 1;
      continue;
    }
    const m = /^[A-Za-z0-9_$?@.]+/.exec(line.slice(i));
    if (m) {
      const w = m[0];
      const up = w.toUpperCase();
      const after = line.slice(i + w.length);
      let cls = '';
      if (!sawMnemonic && /^\s*:/.test(after) && !syn.registers.has(up)) cls = 't-label';
      else if ((NUM.test(w) && /^[0-9$]/.test(w)) || (/^[A-F][0-9A-F]+H$/i.test(w) && !syn.registers.has(up) && !syn.mnemonics.has(up))) cls = 't-num';
      else if (syn.mnemonics.has(up)) { cls = 't-mn'; sawMnemonic = true; }
      else if (syn.registers.has(up)) cls = 't-reg';
      else if (syn.directives.has(up)) { cls = 't-dir'; sawMnemonic = true; }
      out += cls ? `<span class="${cls}">${escapeHtml(w)}</span>` : escapeHtml(w);
      i += w.length;
      continue;
    }
    out += escapeHtml(c);
    i++;
  }
  return out;
}
