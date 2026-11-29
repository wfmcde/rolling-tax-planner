/**
 * Safe recursive-descent arithmetic expression evaluator for inline financial inputs.
 *
 * Supports:
 * - Optional leading `=` (e.g., `= 3*8600`, `= (10800 + 3600)`)
 * - Operators: `+`, `-`, `*`, `/` (plus Unicode `×`, `÷`, `−`), unary `+` / `-`
 * - Decimals and optional currency formatting (`$`, `,`) inside numbers
 * - Arbitrarily nested parentheses `(` `)`
 *
 * Strictly zero `eval()`, zero `new Function()`, and safe against NaN / Infinity /
 * division by zero / deeply nested inputs.
 */

export type MathExpressionResult =
  | {
      ok: true;
      /** Evaluated value rounded to cents (2 decimal places), guaranteed finite. */
      value: number;
      /**
       * True when the input contains a leading `=`, arithmetic operators beyond a single
       * leading minus sign, or grouping parentheses — used to decide whether to show a live
       * evaluated preview while typing.
       */
      isExpression: boolean;
    }
  | {
      ok: false;
      isExpression: boolean;
      /** User-facing inline validation message. */
      error: string;
      /**
       * True when the error is definite even mid-typing (e.g., division by zero or invalid
       * characters) vs. transient mid-typing (e.g., trailing `3 *` while typing the next operand).
       */
      isDefiniteError: boolean;
    };

type Token =
  | { type: 'number'; value: number }
  | { type: 'op'; value: '+' | '-' | '*' | '/' }
  | { type: 'lparen' }
  | { type: 'rparen' };

const MAX_EXPRESSION_LENGTH = 200;
const MAX_PAREN_DEPTH = 32;
const MAX_ABS_RESULT = 1e12;

function round2(n: number): number {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Returns true if the input looks like a math expression (starts with `=`, contains parentheses,
 * or contains arithmetic operators beyond an optional leading unary minus on a single number).
 */
export function isMathExpressionInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('=')) return true;
  if (/[()*\/+×÷]/.test(trimmed)) return true;
  // A minus sign anywhere after index 0 (ignoring leading whitespace) indicates subtraction or expression
  const normalized = trimmed.replace(/−/g, '-');
  const firstMinusIdx = normalized.indexOf('-');
  if (firstMinusIdx > 0) return true;
  if (firstMinusIdx === 0 && normalized.indexOf('-', 1) > 0) return true;
  return false;
}

function tokenize(
  expr: string
): { ok: true; tokens: Token[] } | { ok: false; error: string; isDefiniteError: boolean } {
  const tokens: Token[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }

    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '−' || ch === '*' || ch === '×' || ch === '/' || ch === '÷') {
      const normalized: '+' | '-' | '*' | '/' =
        ch === '×' ? '*' : ch === '÷' ? '/' : ch === '−' ? '-' : ch;
      tokens.push({ type: 'op', value: normalized });
      i++;
      continue;
    }

    if (ch === '$' || ch === '.' || (ch >= '0' && ch <= '9')) {
      const start = i;
      if (ch === '$') i++;
      let hasDigit = false;
      let dotCount = 0;
      let numStr = '';

      while (i < expr.length) {
        const c = expr[i];
        if (c >= '0' && c <= '9') {
          hasDigit = true;
          numStr += c;
          i++;
        } else if (c === ',') {
          i++;
        } else if (c === '.') {
          dotCount++;
          if (dotCount > 1) {
            return {
              ok: false,
              error: 'Invalid decimal number',
              isDefiniteError: true,
            };
          }
          numStr += c;
          i++;
        } else {
          break;
        }
      }

      if (!hasDigit) {
        const rawSlice = expr.slice(start, i);
        // Bare `$` or `.` mid-typing is transient if at end of string
        const atEnd = i >= expr.length;
        return {
          ok: false,
          error: rawSlice === '$' ? 'Enter a number after $' : 'Invalid number',
          isDefiniteError: !atEnd,
        };
      }

      const num = Number(numStr);
      if (!Number.isFinite(num)) {
        return { ok: false, error: 'Number is out of range', isDefiniteError: true };
      }

      tokens.push({ type: 'number', value: num });
      continue;
    }

    if (ch === '=') {
      return {
        ok: false,
        error: 'Only one leading "=" is allowed',
        isDefiniteError: true,
      };
    }

    return {
      ok: false,
      error: `Invalid character "${ch}"`,
      isDefiniteError: true,
    };
  }

  return { ok: true, tokens };
}

class ParseError extends Error {
  isDefiniteError: boolean;
  constructor(message: string, isDefiniteError: boolean) {
    super(message);
    this.isDefiniteError = isDefiniteError;
  }
}

/**
 * Safely evaluates a plain numeric string or simple arithmetic expression without `eval()`.
 */
export function evaluateMathExpression(raw: string): MathExpressionResult {
  const trimmed = raw.trim();
  const isExpression = isMathExpressionInput(trimmed);

  if (!trimmed) {
    return { ok: true, value: 0, isExpression: false };
  }

  if (trimmed.length > MAX_EXPRESSION_LENGTH) {
    return {
      ok: false,
      isExpression: true,
      error: 'Expression is too long',
      isDefiniteError: true,
    };
  }

  const hasLeadingEquals = trimmed.startsWith('=');
  const body = hasLeadingEquals ? trimmed.slice(1).trim() : trimmed;

  if (!body) {
    return {
      ok: false,
      isExpression: true,
      error: 'Enter a number or expression',
      isDefiniteError: false,
    };
  }

  const tokRes = tokenize(body);
  if (!tokRes.ok) {
    return {
      ok: false,
      isExpression: true,
      error: tokRes.error,
      isDefiniteError: tokRes.isDefiniteError,
    };
  }

  const tokens = tokRes.tokens;
  if (tokens.length === 0) {
    return {
      ok: false,
      isExpression: true,
      error: 'Enter a number or expression',
      isDefiniteError: false,
    };
  }

  let pos = 0;
  let depth = 0;

  const peek = (): Token | undefined => tokens[pos];
  const consume = (): Token => tokens[pos++];

  const parseExpression = (): number => {
    let left = parseTerm();
    while (true) {
      const tok = peek();
      if (tok && tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
        consume();
        const right = parseTerm();
        left = tok.value === '+' ? left + right : left - right;
        if (!Number.isFinite(left) || Math.abs(left) > MAX_ABS_RESULT) {
          throw new ParseError('Result is out of range', true);
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parseTerm = (): number => {
    let left = parseUnary();
    while (true) {
      const tok = peek();
      if (tok && tok.type === 'op' && (tok.value === '*' || tok.value === '/')) {
        consume();
        const right = parseUnary();
        if (tok.value === '/') {
          if (right === 0) {
            throw new ParseError('Cannot divide by zero', true);
          }
          left = left / right;
        } else {
          left = left * right;
        }
        if (!Number.isFinite(left) || Math.abs(left) > MAX_ABS_RESULT) {
          throw new ParseError('Result is out of range', true);
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parseUnary = (): number => {
    const tok = peek();
    if (tok && tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
      consume();
      const val = parseUnary();
      return tok.value === '-' ? -val : val;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const tok = peek();
    if (!tok) {
      throw new ParseError('Incomplete math expression', false);
    }

    if (tok.type === 'number') {
      consume();
      return tok.value;
    }

    if (tok.type === 'lparen') {
      consume();
      depth++;
      if (depth > MAX_PAREN_DEPTH) {
        throw new ParseError('Too many nested parentheses', true);
      }
      if (peek()?.type === 'rparen') {
        throw new ParseError('Empty parentheses "()"', true);
      }
      const val = parseExpression();
      const next = peek();
      if (!next) {
        throw new ParseError('Unbalanced parentheses', false);
      }
      if (next.type !== 'rparen') {
        throw new ParseError('Unbalanced parentheses', true);
      }
      consume();
      depth--;
      return val;
    }

    if (tok.type === 'rparen') {
      throw new ParseError('Unbalanced parentheses', true);
    }

    // Unexpected binary operator like `3 * * 2` or `* 5`
    throw new ParseError('Invalid math expression', true);
  };

  try {
    const rawValue = parseExpression();
    if (pos < tokens.length) {
      const leftover = tokens[pos];
      if (leftover.type === 'rparen') {
        return {
          ok: false,
          isExpression: true,
          error: 'Unbalanced parentheses',
          isDefiniteError: true,
        };
      }
      return {
        ok: false,
        isExpression: true,
        error: 'Invalid math expression',
        isDefiniteError: true,
      };
    }

    if (!Number.isFinite(rawValue) || Math.abs(rawValue) > MAX_ABS_RESULT) {
      return {
        ok: false,
        isExpression: true,
        error: 'Result is out of range',
        isDefiniteError: true,
      };
    }

    const rounded = round2(rawValue);
    if (!Number.isFinite(rounded)) {
      return {
        ok: false,
        isExpression: true,
        error: 'Result is out of range',
        isDefiniteError: true,
      };
    }

    return {
      ok: true,
      value: rounded,
      isExpression,
    };
  } catch (err) {
    if (err instanceof ParseError) {
      return {
        ok: false,
        isExpression: true,
        error: err.message,
        isDefiniteError: err.isDefiniteError,
      };
    }
    return {
      ok: false,
      isExpression: true,
      error: 'Invalid math expression',
      isDefiniteError: true,
    };
  }
}
