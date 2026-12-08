// Express 4 doesn't catch rejected promises from async handlers; without this a
// DB error becomes an unhandled rejection instead of a 500.
module.exports = function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
};
