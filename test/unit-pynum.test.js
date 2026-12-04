// Python's numbers, one promise at a time. Every expected value here was printed by Python itself (math.fsum,
// statistics.fmean and pstdev, format(), repr(), str.strip) for the same input, so each test is one sentence about
// how Python computes or prints a number, and the port must agree to the last digit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixed, fmean, fsum, general, percent, pstdev, pyRepr, pyStr, signedInt, strip } from '../src/engine/pynum.js';

// --- math.fsum ------------------------------------------------------------------------------------------------

test('ten tenths sum to exactly one, where adding them one by one falls short', () => {
  assert.equal(fsum([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1]), 1);
});

test('a one survives between two huge numbers that cancel', () => {
  assert.equal(fsum([1e100, 1, -1e100]), 1);
});

test('the sum of no numbers is zero', () => {
  assert.equal(fsum([]), 0);
});

test('a sum of negatives is negative', () => {
  assert.equal(fsum([-0.5, -0.25]), -0.75);
});

test('a sum exactly halfway between two doubles rounds to the even one', () => {
  assert.equal(fsum([1, 2 ** -53]), 1);
});

test('anything at all below the halfway point tips the sum upward, however far down it sits', () => {
  assert.equal(fsum([1, 2 ** -53, 2 ** -200, 2 ** -200]), 1.0000000000000002);
});

test('a halfway sum wider than 64 bits still rounds to even, with nothing invented below it', () => {
  assert.equal(fsum([2 ** 80, 2 ** 27]), 2 ** 80);
});

test('a huge number plus a tiny one is the huge one: a sum too wide for any double is cut down before it is rounded', () => {
  assert.equal(fsum([1e300, 1e-300]), 1e300);
});

test('the two smallest doubles add up exactly', () => {
  assert.equal(fsum([5e-324, 5e-324]), 1e-323);
});

// --- statistics.fmean -----------------------------------------------------------------------------------------

test('the mean is the sum over the count', () => {
  assert.equal(fmean([1, 2, 3, 4]), 2.5);
});

test('the mean rounds the sum first and divides after, so three tenths average 0.10000000000000002', () => {
  assert.equal(fmean([0.1, 0.1, 0.1]), 0.10000000000000002);
});

// --- statistics.pstdev ----------------------------------------------------------------------------------------

test('the textbook eight readings deviate by exactly 2', () => {
  assert.equal(pstdev([2, 4, 4, 4, 5, 5, 7, 9]), 2);
});

test('readings that never move have no deviation', () => {
  assert.equal(pstdev([7.5, 7.5, 7.5, 7.5, 7.5]), 0);
});

test('readings one below and one above zero deviate by 1', () => {
  assert.equal(pstdev([-1, 1]), 1);
});

test('a deviation that is not a whole number is the correctly rounded square root', () => {
  assert.equal(pstdev([0, 0, 3]), 1.4142135623730951);
});

test('a deviation of 1 is not lost on top of a level of a million billion', () => {
  assert.equal(pstdev([1e15 + 1, 1e15 + 3]), 1);
});

test('tiny readings keep their exact binary values: 1e-5 and 3e-5 deviate by just under 1e-5', () => {
  assert.equal(pstdev([1e-5, 3e-5]), 9.999999999999999e-06);
});

test('huge readings, whose variance is wider than the square root works in, are still rounded correctly', () => {
  assert.equal(pstdev([1e20, 3e20, 8e20]), 2.943920288775949e+20);
});

// The variance of these three is a perfect square plus a sliver far below the digits the square root keeps, and the
// root sits exactly halfway between two doubles: only the sliver says which way to round.
test('a variance a sliver above a perfect square rounds its root up, however far below the sliver sits', () => {
  assert.equal(pstdev([0, 63, -6286227336507000832]), 2963355985149566464);
});

test('readings of different sizes are lined up before they are squared', () => {
  assert.equal(pstdev([0.1, 0.2, 0.3]), 0.0816496580927726);
});

// --- format(x, '.Nf') -----------------------------------------------------------------------------------------

test('a half rounds to the even neighbour: 0.5 to 0, 1.5 to 2, 2.5 to 2', () => {
  assert.deepEqual([fixed(0.5, 0), fixed(1.5, 0), fixed(2.5, 0)], ['0', '2', '2']);
});

test('the exact binary value decides the rounding: 2.675 is stored a hair low and prints 2.67', () => {
  assert.equal(fixed(2.675, 2), '2.67');
});

test('more than half rounds up', () => {
  assert.equal(fixed(123.456, 1), '123.5');
});

test('rounding up can carry into a new digit', () => {
  assert.equal(fixed(99.95, 1), '100.0');
});

test('a whole number is padded with zeros to the places asked for', () => {
  assert.equal(fixed(7, 2), '7.00');
});

test('a value under one keeps its leading zero and its inner zeros', () => {
  assert.equal(fixed(0.001, 3), '0.001');
});

test('zero places prints no point', () => {
  assert.equal(fixed(1234.5, 0), '1234');
});

test('a negative number keeps its minus', () => {
  assert.equal(fixed(-1.5, 0), '-2');
});

test('a negative that rounds to zero keeps its minus, as Python prints -0.0', () => {
  assert.equal(fixed(-0.04, 1), '-0.0');
});

test('negative zero prints as -0.0', () => {
  assert.equal(fixed(-0, 1), '-0.0');
});

test("with sign '+', a positive number and zero both get a plus", () => {
  assert.deepEqual([fixed(3, 1, '+'), fixed(0, 1, '+')], ['+3.0', '+0.0']);
});

test("with sign '+', a negative number gets only its minus", () => {
  assert.equal(fixed(-3, 1, '+'), '-3.0');
});

test('a huge number prints every digit, never an exponent', () => {
  assert.equal(fixed(1e21, 0), '1000000000000000000000');
});

test('the smallest double there is prints as zeros', () => {
  assert.equal(fixed(5e-324, 3), '0.000');
});

// --- format(x, '.Ng') -----------------------------------------------------------------------------------------

test('zero prints as 0', () => {
  assert.equal(general(0), '0');
});

test('negative zero prints as -0', () => {
  assert.equal(general(-0), '-0');
});

test('with no precision given, six significant digits are kept', () => {
  assert.equal(general(12345.678), '12345.7');
});

test('trailing zeros after the point are dropped, and the point with them', () => {
  assert.deepEqual([general(1.5, 4), general(2, 4)], ['1.5', '2']);
});

test('the zeros of a whole number are not trailing zeros', () => {
  assert.equal(general(100, 3), '100');
});

test('a number with as many digits as the precision is still printed plain', () => {
  assert.equal(general(100000), '100000');
});

test('one digit more than the precision switches to an exponent', () => {
  assert.equal(general(1000000), '1e+06');
});

test('0.0001 is the smallest number printed plain', () => {
  assert.equal(general(0.0001), '0.0001');
});

test('below 0.0001 the exponent form starts, with a two-digit exponent', () => {
  assert.equal(general(0.00001), '1e-05');
});

test('a small number printed plain keeps only its significant digits', () => {
  assert.equal(general(0.00012345, 2), '0.00012');
});

test('rounding that carries into a new digit moves the point', () => {
  assert.equal(general(9.9996, 4), '10');
});

test('a carry can push a number over into the exponent form', () => {
  assert.equal(general(999.5, 3), '1e+03');
});

test('the mantissa of an exponent is rounded to the precision and trimmed', () => {
  assert.deepEqual([general(123456789, 4), general(120, 2)], ['1.235e+08', '1.2e+02']);
});

test('an exponent of three digits is printed whole', () => {
  assert.equal(general(1e100), '1e+100');
});

test('a tie between two printable values goes to the even one', () => {
  assert.deepEqual([general(1234.5, 4), general(1235.5, 4)], ['1234', '1236']);
});

test('a precision of zero means one significant digit', () => {
  assert.equal(general(123, 0), '1e+02');
});

test('a negative number keeps its minus in both forms', () => {
  assert.deepEqual([general(-1.5, 4), general(-2.5e-5)], ['-1.5', '-2.5e-05']);
});

test('the smallest double there is prints as 4.94066e-324', () => {
  assert.equal(general(5e-324), '4.94066e-324');
});

// --- format(x, '.0%') and format(n, '+d') ---------------------------------------------------------------------

test('a share prints as a whole percent', () => {
  assert.equal(percent(0.8), '80%');
});

test('a share halfway between two percents goes to the even one: 0.125 is 12%', () => {
  assert.equal(percent(0.125), '12%');
});

test('a small negative share prints as -0%, as Python prints it', () => {
  assert.equal(percent(-0.004), '-0%');
});

test('a positive whole number is printed with a plus', () => {
  assert.equal(signedInt(15), '+15');
});

test('a negative whole number is printed with its minus, once', () => {
  assert.equal(signedInt(-15), '-15');
});

test('zero is printed as +0', () => {
  assert.equal(signedInt(0), '+0');
});

// --- repr() and str() -----------------------------------------------------------------------------------------

test('null prints as None', () => {
  assert.equal(pyRepr(null), 'None');
});

test('a missing value prints as None', () => {
  assert.equal(pyRepr(undefined), 'None');
});

test('true and false print capitalised', () => {
  assert.deepEqual([pyRepr(true), pyRepr(false)], ['True', 'False']);
});

test('a number prints as its digits, unquoted', () => {
  assert.deepEqual([pyRepr(3), pyRepr(-2.5)], ['3', '-2.5']);
});

test('plain text is wrapped in single quotes', () => {
  assert.equal(pyRepr('cart'), "'cart'");
});

test('text with an apostrophe switches to double quotes', () => {
  assert.equal(pyRepr("it's"), '"it\'s"');
});

test('text with a double quote stays in single quotes, the double quote untouched', () => {
  assert.equal(pyRepr('say "hi"'), '\'say "hi"\'');
});

test('text with both kinds of quote stays in single quotes and escapes the apostrophe', () => {
  assert.equal(pyRepr('a\'b"c'), '\'a\\\'b"c\'');
});

test('a backslash is doubled', () => {
  assert.equal(pyRepr('back\\slash'), "'back\\\\slash'");
});

test('a line break prints as \\n', () => {
  assert.equal(pyRepr('line\nbreak'), "'line\\nbreak'");
});

test('a carriage return prints as \\r', () => {
  assert.equal(pyRepr('cr\rhere'), "'cr\\rhere'");
});

test('a tab prints as \\t', () => {
  assert.equal(pyRepr('tab\there'), "'tab\\there'");
});

test('any other control character prints as \\x and two hex digits', () => {
  assert.equal(pyRepr('\x01'), "'\\x01'");
});

test('the last control character, 0x1f, is escaped and the space after it is not', () => {
  assert.equal(pyRepr('\x1f '), "'\\x1f '");
});

test('the delete character prints as \\x7f', () => {
  assert.equal(pyRepr('\x7f'), "'\\x7f'");
});

test('accented letters and emoji print as they are', () => {
  assert.equal(pyRepr('café 😀'), "'café 😀'");
});

test('empty text prints as two quotes', () => {
  assert.equal(pyRepr(''), "''");
});

test('a list prints in brackets, its items by the same rules', () => {
  assert.equal(pyRepr([1, 'a', null]), "[1, 'a', None]");
});

test('an object prints as a dict, keys quoted', () => {
  assert.equal(pyRepr({ a: 1, b: [true] }), "{'a': 1, 'b': [True]}");
});

test('an empty list and an empty object print as [] and {}', () => {
  assert.deepEqual([pyRepr([]), pyRepr({})], ['[]', '{}']);
});

test('a fraction under 0.0001 prints as Python prints it, 1e-05', { todo: "pyRepr uses JavaScript's String(), which prints 0.00001 where Python's repr prints 1e-05 (and 1e-7 where Python prints 1e-07)" }, () => {
  assert.equal(pyRepr(0.00001), '1e-05');
});

test('a non-printing character beyond ASCII is escaped as Python escapes it', { todo: "pyRepr escapes only ASCII control characters; Python's repr also escapes U+0080 to U+00A0 as \\x.. and other non-printing characters as \\u...." }, () => {
  assert.equal(pyRepr('a b'), "'a\\xa0b'");
});

test('str() of text is the text itself, unquoted', () => {
  assert.equal(pyStr("it's"), "it's");
});

test('str() of anything else is its repr', () => {
  assert.deepEqual([pyStr(null), pyStr(true), pyStr(['c1'])], ['None', 'True', "['c1']"]);
});

// --- str.strip(chars) -----------------------------------------------------------------------------------------

test('the named characters are stripped from both ends', () => {
  assert.equal(strip('[c1] ', '[] '), 'c1');
});

test('the same characters in the middle are left alone', () => {
  assert.equal(strip('a[b]c', '[] '), 'a[b]c');
});

test('text made only of the named characters strips to nothing', () => {
  assert.equal(strip('[[]]', '[] '), '');
});

test('with no characters named, nothing is stripped', () => {
  assert.equal(strip(' c1 ', ''), ' c1 ');
});
