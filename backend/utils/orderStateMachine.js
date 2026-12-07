/**
 * Declarative Finite State Machine for Order.status transitions with role guards.
 */
const ORDER_TRANSITIONS = Object.freeze({
  Pending: Object.freeze({
    Processing: ['Boss', 'Manager', 'Admin'],
    Cancelled: ['Boss', 'Manager', 'Admin'],
  }),
  Processing: Object.freeze({
    Packed: ['Warehouse', 'Manager', 'Admin'],
    Cancelled: ['Boss', 'Manager', 'Admin'],
  }),
  Packed: Object.freeze({
    'Out for Delivery': ['Warehouse', 'Manager', 'Admin'],
    Cancelled: ['Boss', 'Manager', 'Admin'],
  }),
  'Out for Delivery': Object.freeze({
    Delivered: ['Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'],
  }),
  Delivered: Object.freeze({}),
  Cancelled: Object.freeze({}),
});

/**
 * Validates whether `userRole` may transition an order from `currentStatus` to `nextStatus`.
 * Throws an Error with `.statusCode` (400 for invalid transition, 403 for unauthorized role).
 */
function assertValidOrderTransition(currentStatus, nextStatus, userRole) {
  if (!nextStatus || typeof nextStatus !== 'string') {
    const err = new Error('Target order status is required');
    err.statusCode = 400;
    throw err;
  }

  const allowedTargets = ORDER_TRANSITIONS[currentStatus];
  if (!allowedTargets || !Object.prototype.hasOwnProperty.call(allowedTargets, nextStatus)) {
    const err = new Error(`Invalid status transition: ${currentStatus} -> ${nextStatus}`);
    err.statusCode = 400;
    throw err;
  }

  const permittedRoles = allowedTargets[nextStatus];
  if (!userRole || !permittedRoles.includes(userRole)) {
    const err = new Error(`Role '${userRole || 'Unknown'}' cannot transition order from ${currentStatus} to ${nextStatus}`);
    err.statusCode = 403;
    throw err;
  }

  return true;
}

module.exports = {
  ORDER_TRANSITIONS,
  assertValidOrderTransition,
};
