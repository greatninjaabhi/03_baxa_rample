import { AREAS, CONCEPT_TYPES, type Area } from "../../core/vocab";
import { maxVoiceoverWords } from "../../core/storyboard-rules";

export { AREAS, CONCEPT_TYPES, type Area };
export const maxWordsFor = (durationS: number) => maxVoiceoverWords(durationS);
