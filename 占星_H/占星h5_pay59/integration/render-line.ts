import { readFileSync } from 'node:fs';
import { ASTRO_COPY } from '../src/astrology';
import { lineReading } from '../src/lineReading';
import type { Language } from '../src/language';
import type { Answers } from '../src/reportService';

const data: { language: Language; date: string; sunSign: number; phaseIndex: number; approximate: boolean; answers: Answers } =
  JSON.parse(readFileSync(0, 'utf8'));
const copy = ASTRO_COPY[data.language];
const phaseName = (data.approximate ? copy.approximatePhase : copy.phase) + ' · ' + copy.phaseNames[data.phaseIndex];
process.stdout.write(JSON.stringify(lineReading({ ...data, phaseName, phaseObservation: copy.phaseObservations[data.phaseIndex] })));
