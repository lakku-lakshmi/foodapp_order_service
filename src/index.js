require('dotenv').config();
const express = require('express');
const correlation = require('./middleware/correlation');
const { notFound, errorHandler } = require('./middleware/error');

const app = express();
app.use(express.json());
app.use(correlation);

app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'order-service' }));
app.use('/v1/orders', require('./routes/orders'));

app.use(notFound);
app.use(errorHandler);

const port = Number(process.env.PORT || 4003);
app.listen(port, () => console.log(`order-service listening on :${port}`));
