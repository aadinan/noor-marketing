# ERP Backend Services

The backend system is built with Node.js, Express 5, and MongoDB (Mongoose 9). It provides RESTful APIs for both the React web dashboard and Flutter mobile app.

## Prerequisites

- Node.js v18+
- MongoDB (local instance or MongoDB Atlas cluster)
- npm

## Installation & Configuration

1. Install dependencies:
   ```powershell
   cd backend
   npm install
   ```

2. Create `backend/.env`:
   ```env
   PORT=5000
   MONGO_URI=your_mongodb_connection_string
   JWT_SECRET=your_jwt_secret_key
   ```

## Database Seeding & Running the Server

Seed all 18 collections:
```powershell
node seed.js
```

Start the server:
```powershell
node server.js
# or with nodemon:
npx nodemon server.js
```

By default, the server listens on `http://localhost:5000`.

## API Documentation

For full endpoint details across all 21 route modules, see [`docs/API_DOCUMENTATION.md`](../docs/API_DOCUMENTATION.md).
