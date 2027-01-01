import { test } from 'node:test'
import assert from 'node:assert/strict'
import { daysInMonth, daysUntil } from '../src/lib/birthdays.js'

test('daysUntil counts whole days, across new year and leap days', () => {
  const late = new Date(2027, 11, 31, 23, 59)
  assert.equal(daysUntil({ month: 12, day: 31 }, late), 0)
  assert.equal(daysUntil({ month: 1, day: 1 }, late), 1)
  assert.equal(daysUntil({ month: 12, day: 30 }, late), 365)
  assert.equal(daysUntil({ month: 2, day: 29 }, new Date(2027, 1, 28)), 1, 'March 1 in a normal year')
  assert.equal(daysUntil({ month: 2, day: 29 }, new Date(2028, 1, 28)), 1)
  assert.equal(daysUntil({ month: 3, day: 20 }, new Date(2027, 2, 10)), 10, 'over a clock change')
  assert.equal(daysInMonth(2), 29)
})
