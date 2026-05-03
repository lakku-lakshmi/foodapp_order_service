class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function notFound(req, res) {
  res.status(404).json({ code: 'NOT_FOUND', message: `Route ${req.method} ${req.originalUrl} not found`, correlationId: req.correlationId });
}

function errorHandler(err, req, res, _next) {
  const status = err.status || 500;
  const code = err.code || 'INTERNAL_ERROR';
  const message = err.message || 'Unexpected error';
  if (status >= 500) console.error(`[${req.correlationId}]`, err);
  res.status(status).json({ code, message, correlationId: req.correlationId });
}

module.exports = { HttpError, notFound, errorHandler };
