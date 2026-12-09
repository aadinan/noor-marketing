// Centralized Error Handler Middleware
// Catches validation errors, duplicates, and general exceptions
const logger = require('../utils/logger');

const errorHandler = (err, req, res, _next) => {
    let error = { ...err };
    error.message = err.message;

    // Emit structured JSON error log outside unit tests unless explicitly enabled
    if (process.env.LOG_HTTP === 'true' || (process.env.NODE_ENV !== 'test' && !process.env.NODE_TEST_CONTEXT)) {
        logger.error('request_error', {
            requestId: req?.requestId || null,
            method: req?.method,
            path: req?.originalUrl || req?.path,
            err,
        });
    }

    // Mongoose bad ObjectId
    if (err.name === 'CastError') {
        const message = `Resource not found`;
        return res.status(404).json({ success: false, message });
    }

    // Mongoose duplicate key
    if (err.code === 11000) {
        const message = 'Duplicate field value entered';
        return res.status(409).json({ success: false, message });
    }

    // Mongoose validation error
    if (err.name === 'ValidationError') {
        const message = Object.values(err.errors).map(val => val.message).join(', ');
        return res.status(422).json({ success: false, message });
    }

    // MongoDB offline graceful fallback (strictly non-production only per AGENTS.md §1)
    if (
        err.name === 'MongooseError' ||
        err.name === 'MongoNetworkError' ||
        err.name === 'MongoServerSelectionError' ||
        (err.message && (
            err.message.includes('buffering timed out') ||
            err.message.includes('Client must be connected') ||
            err.message.includes('before initial connection is complete')
        ))
    ) {
        if (process.env.NODE_ENV === 'production') {
            return res.status(503).json({ success: false, message: 'Service temporarily unavailable (database offline)' });
        }
        console.warn('[AI Studio] Database offline — returning mock empty response');
        if (req.method === 'GET') {
            return res.json(req.path.endsWith('s') || req.path.endsWith('s/') ? [] : {});
        }
        return res.status(503).json({ success: false, message: 'Service temporarily unavailable (database offline)' });
    }

    res.status(error.statusCode || 500).json({
        success: false,
        message: error.message || 'Server Error'
    });
};

module.exports = { errorHandler };
