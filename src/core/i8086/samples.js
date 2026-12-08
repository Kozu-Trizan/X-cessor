// Sample programs for the 8086 (all assemble cleanly and terminate; verified by tests).

const hello = `; Hello World - prints a message with DOS INT 21h, function 09h
.MODEL SMALL
.STACK 100h

.DATA
msg     DB  'Hello, World!', 0Dh, 0Ah, '$'

.CODE
main    PROC
        MOV  AX, @DATA      ; DS = our data segment
        MOV  DS, AX
        MOV  AH, 09h        ; DOS: print the '$'-terminated string at DS:DX
        LEA  DX, msg
        INT  21h
        MOV  AX, 4C00h      ; DOS: exit with return code 0
        INT  21h
main    ENDP
        END  main
`;

const sum = `; Sum of an array of words; the result is stored in the variable SUM
        ORG  100h
        JMP  start

nums    DW   120, 45, 300, 7, 1000, 28
count   EQU  ($ - nums) / 2  ; number of elements (6)
total   DW   ?               ; result: 1500 = 05DCh

start:  LEA  SI, nums        ; SI -> first element
        MOV  CX, count       ; loop counter
        XOR  AX, AX          ; running sum = 0
next:   ADD  AX, [SI]        ; add the current word
        ADD  SI, 2           ; advance to the next word
        LOOP next
        MOV  total, AX       ; store the result
        HLT
`;

const factorial = `; Factorial of N (8-bit input, 16-bit result) with a recursive procedure
.MODEL SMALL
.DATA
n       DB  7               ; input (0..8 fits in 16 bits)
result  DW  ?               ; 7! = 5040 = 13B0h

.CODE
start:  MOV  AX, @DATA
        MOV  DS, AX
        MOV  AL, n
        XOR  AH, AH         ; AX = n
        CALL fact
        MOV  result, AX
        MOV  AX, 4C00h      ; exit
        INT  21h

; fact: input AX = n, output AX = n!   (recursion uses the stack)
fact    PROC
        CMP  AX, 1
        JBE  base           ; 0! = 1! = 1
        PUSH AX             ; save n
        DEC  AX
        CALL fact           ; AX = (n-1)!
        POP  BX             ; BX = n
        MUL  BX             ; DX:AX = n * (n-1)!
        RET
base:   MOV  AX, 1
        RET
fact    ENDP
        END  start
`;

const reverse = `; Reverse a string in place, then print it with INT 21h / 09h
        ORG  100h
        JMP  start

text    DB   'Microprocessor'
len     EQU  $ - text       ; string length
        DB   0Dh, 0Ah, '$'  ; newline + terminator for function 09h

start:  LEA  SI, text            ; SI -> first character
        LEA  DI, text + len - 1  ; DI -> last character
swap:   CMP  SI, DI
        JAE  show                ; pointers met: done
        MOV  AL, [SI]
        XCHG AL, [DI]            ; swap [SI] and [DI]
        MOV  [SI], AL
        INC  SI
        DEC  DI
        JMP  swap
show:   MOV  DX, OFFSET text
        MOV  AH, 09h
        INT  21h
        MOV  AX, 4C00h
        INT  21h
`;

const bubble = `; Bubble sort of an array of bytes (ascending order)
.MODEL SMALL
.DATA
arr     DB  64, 25, 12, 22, 11, 90, 3, 47
n       EQU 8

.CODE
start:  MOV  AX, @DATA
        MOV  DS, AX
        MOV  CX, n - 1       ; number of passes
outer:  PUSH CX              ; CX = comparisons in this pass
        LEA  SI, arr
inner:  MOV  AL, [SI]
        CMP  AL, [SI+1]
        JBE  noswap          ; already in order
        XCHG AL, [SI+1]      ; swap arr[i] and arr[i+1]
        MOV  [SI], AL
noswap: INC  SI
        LOOP inner
        POP  CX
        LOOP outer
        HLT                  ; arr = 3, 11, 12, 22, 25, 47, 64, 90
        END  start
`;

const upper = `; Read a line from the keyboard (INT 21h / 0Ah) and print it in UPPERCASE
.MODEL SMALL
.DATA
prompt  DB  'Type something: $'
buffer  DB  40              ; maximum characters (including Enter)
        DB  ?               ; DOS stores the number of characters typed here
        DB  40 DUP(?)       ; the characters
crlf    DB  0Dh, 0Ah, '$'

.CODE
start:  MOV  AX, @DATA
        MOV  DS, AX
        MOV  AH, 09h         ; show the prompt
        LEA  DX, prompt
        INT  21h
        MOV  AH, 0Ah         ; buffered keyboard input
        LEA  DX, buffer
        INT  21h
        MOV  AH, 09h         ; new line
        LEA  DX, crlf
        INT  21h

        LEA  SI, buffer + 2  ; SI -> first character
        MOV  CL, buffer + 1  ; CX = number of characters
        XOR  CH, CH
        JCXZ done
convert: MOV DL, [SI]
        CMP  DL, 'a'
        JB   print
        CMP  DL, 'z'
        JA   print
        SUB  DL, 20h         ; 'a'..'z' -> 'A'..'Z'
print:  MOV  AH, 02h         ; DOS: print the character in DL
        INT  21h
        INC  SI
        LOOP convert
done:   MOV  AX, 4C00h
        INT  21h
        END  start
`;

const bits = `; Count the 1 bits of a word, then add two packed-BCD numbers with DAA
        ORG  100h
        JMP  start

value   DW   0B5A3h          ; 1011 0101 1010 0011b -> 9 one bits
ones    DB   ?
bcd1    DB   47h             ; 47 (packed BCD)
bcd2    DB   38h             ; 38 (packed BCD)
bcdsum  DB   ?               ; 47 + 38 = 85 -> 85h

start:  MOV  AX, value
        XOR  BL, BL          ; bit counter
        MOV  CX, 16
count:  SHL  AX, 1           ; top bit -> CF
        ADC  BL, 0           ; BL = BL + CF
        LOOP count
        MOV  ones, BL        ; 9

        MOV  AL, bcd1
        ADD  AL, bcd2        ; binary sum 7Fh
        DAA                  ; decimal adjust -> 85h
        MOV  bcdsum, AL
        HLT
`;

const counter = `; Decimal counter 00..99 on output port 00h (watch the port / 7-segment view)
        ORG  100h
start:  XOR  AL, AL          ; count = 00
again:  OUT  00h, AL         ; show the count
        CALL delay
        ADD  AL, 1
        DAA                  ; keep the count in packed BCD
        JNC  again           ; 99 + 1 = 00 with CF = 1: stop
        HLT

delay   PROC                 ; short software delay
        PUSH CX
        MOV  CX, 20
spin:   LOOP spin
        POP  CX
        RET
delay   ENDP
`;

const mk = (id, title, notes, source) => ({ id, title, origin: 0x0100, notes, source, data: [] });

export const samples = [
  mk('hello', 'Hello World', 'Print a string with DOS INT 21h, function 09h.', hello),
  mk('sum-array', 'Sum of an array', 'Add an array of words with LOOP and store the result in a variable.', sum),
  mk('factorial', 'Factorial (recursive)', 'Compute 7! = 5040 with a recursive CALL/RET procedure and MUL.', factorial),
  mk('reverse', 'Reverse a string', 'Reverse a string in place with two pointers, then print it.', reverse),
  mk('bubble-sort', 'Bubble sort', 'Sort an array of bytes in memory with nested LOOPs and XCHG.', bubble),
  mk('uppercase', 'Keyboard line to uppercase', 'Read a line with INT 21h/0Ah and echo it in uppercase.', upper),
  mk('bits-bcd', 'Count bits & BCD add', 'Count the 1 bits of a word with SHL/ADC and add two BCD numbers with DAA.', bits),
  mk('port-counter', 'Port counter 00-99', 'Output a decimal (BCD) counter to port 00h for the port / 7-segment view.', counter),
];
