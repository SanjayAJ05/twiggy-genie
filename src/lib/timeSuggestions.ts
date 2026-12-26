export interface TimeOfDaySuggestions {
  heading: string;
  suggestions: readonly [string, string];
}

export function getTimeOfDaySuggestions(date: Date = new Date()): TimeOfDaySuggestions {
  const hour = date.getHours();

  if (hour >= 5 && hour < 11) {
    return {
      heading: 'Good morning',
      suggestions: ['Show me idli or dosa', 'Something light for breakfast'],
    };
  }

  if (hour >= 11 && hour < 16) {
    return {
      heading: 'Lunch time',
      suggestions: ['Show me a veg thali', 'Biryani for lunch under 300'],
    };
  }

  if (hour >= 16 && hour < 19) {
    return {
      heading: 'Evening snacks',
      suggestions: ['Show me pani puri or vada pav', 'Something sweet under 150'],
    };
  }

  if (hour >= 19 && hour < 23) {
    return {
      heading: 'Dinner time',
      suggestions: ['Show me dinner options under 400', 'Something with paneer'],
    };
  }

  return {
    heading: 'Late night',
    suggestions: ['Something light like khichdi', 'Show me what is open now'],
  };
}
