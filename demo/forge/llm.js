// '@forge/llm' in the browser demo: Claude's replies are whatever ../claude.js answers with (recorded, or wrong on
// purpose). No model is called.
import { answer } from '../claude.js';

export const chat = (request) => answer(request);
export const list = async () => null; // no list to read: the app keeps its pinned models
