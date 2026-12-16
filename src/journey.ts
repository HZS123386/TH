export const ASTROLOGY_STEPS = ['birth', 'time', 'origin', 'chart', 'relationship', 'futureGoals', 'sky'] as const;

export type JourneyStep = (typeof ASTROLOGY_STEPS)[number];
