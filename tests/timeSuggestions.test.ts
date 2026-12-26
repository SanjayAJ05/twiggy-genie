import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getTimeOfDaySuggestions } from '../src/lib/timeSuggestions.ts';

function localTime(hour: number, minute = 0): Date {
  return new Date(2026, 0, 15, hour, minute, 0, 0);
}

describe('getTimeOfDaySuggestions', () => {
  it('returns Good morning suggestions for 05:00-10:59', () => {
    assert.deepEqual(getTimeOfDaySuggestions(localTime(5, 0)), {
      heading: 'Good morning',
      suggestions: ['Show me idli or dosa', 'Something light for breakfast'],
    });
    assert.deepEqual(getTimeOfDaySuggestions(localTime(10, 59)), {
      heading: 'Good morning',
      suggestions: ['Show me idli or dosa', 'Something light for breakfast'],
    });
  });

  it('returns Lunch time suggestions for 11:00-15:59', () => {
    assert.deepEqual(getTimeOfDaySuggestions(localTime(11, 0)), {
      heading: 'Lunch time',
      suggestions: ['Show me a veg thali', 'Biryani for lunch under 300'],
    });
    assert.deepEqual(getTimeOfDaySuggestions(localTime(15, 59)), {
      heading: 'Lunch time',
      suggestions: ['Show me a veg thali', 'Biryani for lunch under 300'],
    });
  });

  it('returns Evening snacks suggestions for 16:00-18:59', () => {
    assert.deepEqual(getTimeOfDaySuggestions(localTime(16, 0)), {
      heading: 'Evening snacks',
      suggestions: ['Show me pani puri or vada pav', 'Something sweet under 150'],
    });
    assert.deepEqual(getTimeOfDaySuggestions(localTime(18, 59)), {
      heading: 'Evening snacks',
      suggestions: ['Show me pani puri or vada pav', 'Something sweet under 150'],
    });
  });

  it('returns Dinner time suggestions for 19:00-22:59', () => {
    assert.deepEqual(getTimeOfDaySuggestions(localTime(19, 0)), {
      heading: 'Dinner time',
      suggestions: ['Show me dinner options under 400', 'Something with paneer'],
    });
    assert.deepEqual(getTimeOfDaySuggestions(localTime(22, 59)), {
      heading: 'Dinner time',
      suggestions: ['Show me dinner options under 400', 'Something with paneer'],
    });
  });

  it('returns Late night suggestions for 23:00-04:59', () => {
    assert.deepEqual(getTimeOfDaySuggestions(localTime(23, 0)), {
      heading: 'Late night',
      suggestions: ['Something light like khichdi', 'Show me what is open now'],
    });
    assert.deepEqual(getTimeOfDaySuggestions(localTime(0, 0)), {
      heading: 'Late night',
      suggestions: ['Something light like khichdi', 'Show me what is open now'],
    });
    assert.deepEqual(getTimeOfDaySuggestions(localTime(4, 59)), {
      heading: 'Late night',
      suggestions: ['Something light like khichdi', 'Show me what is open now'],
    });
  });
});
