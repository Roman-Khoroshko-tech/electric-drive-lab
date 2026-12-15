import { simulate } from './model.js';

let sentDirect = false;
self.onmessage = ({ data: { id, coastTime, closeTime } }) => {
  try {
    const moving = simulate({ coastTime, closeTime });
    if (!sentDirect) {
      const direct = simulate({ fromRest: true });
      // The direct-start reference is sent once and then cached by the view.
      self.postMessage({ id, moving, direct }, [...buffers(moving), ...buffers(direct)]);
      sentDirect = true;
    } else {
      self.postMessage({ id, moving }, buffers(moving));
    }
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};

function buffers({ current, torque, load, rpm }) {
  return [...current, torque, load, rpm].map(series => series.buffer);
}

