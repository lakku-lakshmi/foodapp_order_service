const { randomUUID } = require('crypto');
module.exports = (req, res, next) => {
  const id = req.header('X-Correlation-Id') || randomUUID();
  req.correlationId = id;
  res.setHeader('X-Correlation-Id', id);
  next();
};
