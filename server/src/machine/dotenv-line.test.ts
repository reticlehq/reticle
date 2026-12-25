import { describe, expect, it } from 'vitest';
import { dotEnvPair } from './dotenv-line.js';

describe('dotEnvPair', () => {
  it.each([
    ['A=1', '1'],
    ['  A = 1  \r', '1'],
    ['export A=1', '1'],
    ['A=1 # one', '1'],
    ['A=1\t# one', '1'],
    ['A="1" # one', '1'],
    ["A='1' # it's one", '1'],
    ['A="1" # the "first"', '1'],
    ['A=', ''],
    ['A= # nothing', ''],
    ['A="" # nothing', ''],
    // A `#` inside the value belongs to it.
    ['A=ab#cd', 'ab#cd'],
    ['A="ab # cd"', 'ab # cd'],
    ['A="ab # cd" # note', 'ab # cd'],
    ['A=http://localhost:3000/#/login', 'http://localhost:3000/#/login'],
    // Quotes that do not enclose the value stay.
    ["A=it's", "it's"],
    ['A="ab', '"ab'],
    ['A="{"b":1}"', '{"b":1}'],
    ['A=b=c', 'b=c'],
  ])('reads %s', (line, value) => {
    expect(dotEnvPair(line)).toEqual({ key: 'A', value });
  });

  it.each(['', '   ', '# A=1', 'not a pair', '=1', 'export'])('reads no pair from "%s"', (line) => {
    expect(dotEnvPair(line)).toBeUndefined();
  });

  it('reads a variable that is named export', () => {
    expect(dotEnvPair('export=1')).toEqual({ key: 'export', value: '1' });
  });
});
