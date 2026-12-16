import { simulate } from './model.js';

self.onmessage = ({ data: { id, coastTime, coastLaw, closeTime } }) => {
  try {
    const moving = simulate({ coastTime, coastLaw, closeTime });
    const direct = simulate({ fromRest: true, closeTime });
    self.postMessage({ id, moving, direct }, [...buffers(moving), ...buffers(direct)]);
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};

function buffers({ current, torque, load, rpm }) {
  return [...current, torque, load, rpm].map(series => series.buffer);
}

