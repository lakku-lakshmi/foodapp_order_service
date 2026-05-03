function parsePaging(q) {
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(q.pageSize, 10) || 20));
  return { page, pageSize, offset: (page - 1) * pageSize, limit: pageSize };
}

function buildFilters(q, allowed) {
  const where = [], values = [];
  for (const [key, col] of Object.entries(allowed)) {
    if (q[key] !== undefined && q[key] !== '') {
      values.push(q[key]);
      where.push(`${col} = $${values.length}`);
    }
  }
  return { where: where.length ? 'WHERE ' + where.join(' AND ') : '', values };
}

module.exports = { parsePaging, buildFilters };
