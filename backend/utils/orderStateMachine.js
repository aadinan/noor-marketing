/**
 * Declarative Finite State Machine for Order.status transitions with role guards.
 *
 * Business rules:
 * - Boss is excluded from warehouse fulfillment transitions (Processing -> Packed -> Out for Delivery, Delivery Failed -> Packed).
 * - Manager holds full override authority across approvals, pipeline transitions, and cancellations.
 * - Refused/failed deliveries transition Out for Delivery -> Delivery Failed (re-dispatchable -> Packed, or -> Cancelled with atomic restock/reversal).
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
    'Delivery Failed': ['Salesman', 'Warehouse', 'Manager', 'Admin'],
    Cancelled: ['Boss', 'Manager', 'Admin'],
  }),
  'Delivery Failed': Object.freeze({
    Packed: ['Warehouse', 'Manager', 'Admin'],
    Cancelled: ['Boss', 'Manager', 'Admin'],
  }),
  Delivered: Object.freeze({}),
  Cancelled: Object.freeze({}),
});

/**
 * Statuses where inventory has already been reserved and retailer balance booked.
 */
const STOCK_RESERVED_STATUSES = Object.freeze([
  'Processing',
  'Packed',
  'Out for Delivery',
  'Delivery Failed',
]);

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

/**
 * Blocks financial side-effect transitions from going through generic status endpoints.
 * Pending -> Processing must go through PUT /api/orders/:id/approve-credit (stock deduction + balance booking).
 * * -> Cancelled must go through POST /api/orders/:id/cancel (atomic restock + balance reversal).
 */
function assertGenericStatusEndpointAllowed(currentStatus, nextStatus) {
  if (currentStatus === 'Pending' && nextStatus === 'Processing') {
    const err = new Error('Use PUT /api/orders/:id/approve-credit to approve Pending orders and reserve stock.');
    err.statusCode = 400;
    throw err;
  }
  if (nextStatus === 'Cancelled') {
    const err = new Error('Use POST /api/orders/:id/cancel to cancel orders and restore stock/balance.');
    err.statusCode = 400;
    throw err;
  }
  return true;
}

module.exports = {
  ORDER_TRANSITIONS,
  STOCK_RESERVED_STATUSES,
  assertValidOrderTransition,
  assertGenericStatusEndpointAllowed,
};
