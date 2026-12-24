// Keep the original URL, including the host, and use the existing bot manager.
export default {
  fetch(request, env) {
    return env.SYNCORA.fetch(request);
  },
};
