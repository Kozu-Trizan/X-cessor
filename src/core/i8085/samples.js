// Sample programs for the 8085. Each one assembles cleanly and terminates (except the
// interrupt demo, which idles until stopped).

const bytes = (start, list) => list.map((value, i) => ({ addr: start + i, value }));

export const SAMPLES_8085 = [
  {
    id: 'hex-display',
    title: 'Hex Display — BCD to 7-segment',
    origin: 0x3000,
    notes: 'Shows the digits 0–9 on output port 03H using a segment lookup table at 6070H. Runs in real time: about four digits per second at 1 MHz.',
    io: { mode: 'segments', activeLow: false },
    data: bytes(0x6070, [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f]),
    source: `; BCD to seven-segment display
; Segment patterns (gfedcba) for 0-9 are stored at 6070H.

        LXI H, 6070H    ; HL -> segment table
        MVI C, 0AH      ; ten digits
SHOW:   MOV A, M        ; fetch the pattern
        OUT 03H         ; drive the display on port 03H
        CALL DELAY      ; ~0.25 s at 1 MHz
        INX H
        DCR C
        JNZ SHOW
        HLT

; About 240 000 T-states: 10 000 x 24
DELAY:  LXI D, 2710H
WAIT:   DCX D
        MOV A, D
        ORA E
        JNZ WAIT
        RET
`,
  },
  {
    id: 'sort',
    title: 'Sorting of Numbers',
    origin: 0x8000,
    notes: 'Bubble sort in ascending order. 2050H holds the count N; the numbers follow from 2051H.',
    data: bytes(0x2050, [0x06, 0x45, 0x12, 0x9a, 0x03, 0x7f, 0x21]),
    source: `; Bubble sort (ascending)
; 2050H = count N, data from 2051H

START:  LXI H, 2050H
        MOV C, M        ; C = N
        DCR C           ; N-1 passes
PASS:   MOV D, C        ; comparisons in this pass
        LXI H, 2051H
CMPLP:  MOV A, M
        INX H
        CMP M           ; compare with the next number
        JC NOSWAP       ; already in order
        JZ NOSWAP
        MOV B, M        ; swap [HL-1] and [HL]
        MOV M, A
        DCX H
        MOV M, B
        INX H
NOSWAP: DCR D
        JNZ CMPLP
        DCR C
        JNZ PASS
        HLT
`,
  },
  {
    id: 'add5',
    title: 'Addition of 5 Bytes',
    origin: 0x8000,
    notes: 'Adds the five bytes at 2050H–2054H. The 16-bit sum goes to 2060H (low) and 2061H (high).',
    data: [...bytes(0x2050, [0x98, 0x4a, 0x7f, 0xc3, 0x21]), ...bytes(0x2060, [0x00, 0x00])],
    source: `; Sum of five bytes with carry
        LXI H, 2050H
        MVI C, 05H
        XRA A           ; A = 0, CY = 0
        MOV B, A        ; B counts carries
NEXT:   ADD M
        JNC SKIP
        INR B
SKIP:   INX H
        DCR C
        JNZ NEXT
        STA 2060H       ; low byte
        MOV A, B
        STA 2061H       ; high byte
        HLT
`,
  },
  {
    id: 'largest-smallest',
    title: 'Find Largest & Smallest',
    origin: 0x9000,
    notes: 'Eight readings are stored from 2050H. The largest goes to port 00H and 2060H, the smallest to port 01H and 2061H.',
    data: [...bytes(0x2050, [0x48, 0x32, 0xf2, 0x38, 0x37, 0x40, 0x82, 0x8a]), ...bytes(0x2060, [0, 0])],
    source: `; Largest and smallest of 8 readings
START:  LXI H, 2050H
        MVI C, 08H
        MOV D, M        ; D = largest so far
        MOV E, M        ; E = smallest so far
        DCR C
NEXT:   INX H
        MOV A, M
        CMP D
        JC NOTBIG       ; A < D
        MOV D, A
NOTBIG: CMP E
        JNC NOTSML      ; A >= E
        MOV E, A
NOTSML: DCR C
        JNZ NEXT

        MOV A, D
        OUT 00H         ; largest on port 00H
        STA 2060H
        MOV A, E
        OUT 01H         ; smallest on port 01H
        STA 2061H
        HLT
`,
  },
  {
    id: 'copy',
    title: 'Copy Data',
    origin: 0x8000,
    notes: 'Six bytes stored from 2055H are copied to 2085H onwards.',
    data: [...bytes(0x2055, [0x22, 0xa5, 0xb2, 0x99, 0x7f, 0x37]), ...bytes(0x2085, [0, 0, 0, 0, 0, 0])],
    source: `; Block copy: 2055H.. -> 2085H..
START:  LXI H, 2055H    ; source
        LXI D, 2085H    ; destination
        MVI B, 06H      ; count
NEXT:   MOV A, M
        STAX D
        INX H
        INX D
        DCR B
        JNZ NEXT
        HLT
`,
  },
  {
    id: 'reverse-copy',
    title: 'Reverse Copy Data',
    origin: 0x8000,
    notes: 'Six bytes from 2055H are copied to 2085H–208AH in reverse order.',
    data: [...bytes(0x2055, [0x22, 0xa5, 0xb2, 0x99, 0x7f, 0x37]), ...bytes(0x2085, [0, 0, 0, 0, 0, 0])],
    source: `; Reverse block copy
START:  LXI H, 2055H    ; source (first byte)
        LXI D, 208AH    ; destination (last byte)
        MVI B, 06H
NEXT:   MOV A, M
        STAX D
        INX H
        DCX D
        DCR B
        JNZ NEXT
        HLT
`,
  },
  {
    id: 'multiply',
    title: 'Multiply Two 8-bit Numbers',
    origin: 0x8000,
    notes: 'Shift-and-add multiplication: [2050H] x [2051H] -> 16-bit product at 2052H (low) / 2053H (high).',
    data: [...bytes(0x2050, [0x25, 0x13]), ...bytes(0x2052, [0, 0])],
    source: `; 8 x 8 -> 16-bit multiplication (shift and add)
        LDA 2050H
        MOV E, A
        MVI D, 00H      ; DE = multiplicand
        LDA 2051H
        MOV C, A        ; C = multiplier
        LXI H, 0000H    ; HL = product
        MVI B, 08H      ; 8 bits
LOOP:   DAD H           ; product <<= 1
        MOV A, C
        RLC             ; next multiplier bit (MSB first) -> CY
        MOV C, A
        JNC SKIP
        DAD D           ; add the multiplicand
SKIP:   DCR B
        JNZ LOOP
        SHLD 2052H
        HLT
`,
  },
  {
    id: 'bcd-add',
    title: 'BCD Addition (DAA)',
    origin: 0x8000,
    notes: 'Adds two packed-BCD numbers at 2050H and 2051H. The BCD sum goes to 2052H and the carry to 2053H.',
    data: [...bytes(0x2050, [0x45, 0x38]), ...bytes(0x2052, [0, 0])],
    source: `; Packed BCD addition: 45 + 38 = 83
        LXI H, 2050H
        MVI C, 00H      ; carry
        MOV A, M
        INX H
        ADD M
        DAA             ; decimal adjust
        JNC STORE
        INR C
STORE:  STA 2052H
        MOV A, C
        STA 2053H
        HLT
`,
  },
  {
    id: 'led-counter',
    title: 'LED Binary Counter',
    origin: 0x8000,
    notes: 'Counts 00H to FFH on port 00H with a short delay so the LEDs visibly count. Turn real-time execution off to finish instantly.',
    io: { mode: 'hex', activeLow: false },
    data: [],
    source: `; Binary counter on port 00H
        MVI B, 00H
LOOP:   MOV A, B
        OUT 00H
        CALL DELAY
        INR B
        JNZ LOOP        ; stops after wrapping to 00H
        HLT

DELAY:  LXI D, 0800H    ; ~49 ms at 1 MHz
WAIT:   DCX D
        MOV A, D
        ORA E
        JNZ WAIT
        RET
`,
  },
  {
    id: 'interrupt',
    title: 'Interrupt Demo (RST 7.5)',
    origin: 0x8000,
    notes: 'Run it, then press RST 7.5 in the I/O panel. Each interrupt increments the count shown on port 00H. Press Stop to finish.',
    data: [],
    source: `; RST 7.5 interrupt counter
        ORG 003CH       ; RST 7.5 vector
        JMP ISR

        ORG 8000H
START:  LXI SP, 0FFF0H
        MVI A, 1BH      ; SIM: reset R7.5, enable masks, unmask 7.5 only
        SIM
        MVI B, 00H
        EI
IDLE:   MOV A, B
        OUT 00H
        JMP IDLE

ISR:    INR B           ; count the interrupt
        EI
        RET

        END START
`,
  },
];
