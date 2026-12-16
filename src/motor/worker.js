import { simulate } from './model.js';

self.onmessage = ({ data: { id, coastTime, closeTime } }) => {
  try {
    const moving = simulate({ coastTime, closeTime });
    const direct = simulate({ fromRest: true, closeTime });
    self.postMessage({ id, moving, direct }, [...buffers(moving), ...buffers(direct)]);
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};

function buffers({ current, torque, load, rpm }) {
  return [...current, torque, load, rpm].map(series => series.buffer);
}

