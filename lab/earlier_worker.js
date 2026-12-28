// Learning from points already checked (earlier.js), beside the page: working out each one's paths takes a second or more.
// In: {job, learn: recording} or {job, suggest: [recording, lessons, line]}. Out: {job, answer} or {job, error}.
import {lessonFrom, suggestStart} from './earlier.js';

onmessage = ({data: {job, learn, suggest}}) => {
  try {
    postMessage({job, answer: learn ? lessonFrom(learn) : suggestStart(...suggest)});
  } catch (error) {
    postMessage({job, error: error.message});
  }
};
