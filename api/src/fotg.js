import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import logger from "morgan";
import bodyParser from "body-parser";
import dotenv from "dotenv";
import { connectDb } from "./db.js";
import swaggerUi from "swagger-ui-express";
import { assertStrongJwtSecret } from "./secret.js";
import { redactQueryToken } from "./redact.js";
import { ensureIndexes } from "./indexes.js";
import { createLimiters } from "./rateLimits.js";

const require = createRequire(import.meta.url);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

dotenv.config({ path: path.join(__dirname, "../../.env") });

assertStrongJwtSecret();

const db = connectDb({
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  host: process.env.DB_HOST_NAME,
  name: process.env.DB_NAME,
});

// Keep trying until the database answers, so starting before MongoDB is up (or
// a restart of it) still ends with the indexes created.
async function connectWithRetry(delayMs = 5000) {
  for (;;) {
    try {
      await db.ready();
      console.log(new Date().toISOString(), "database connected");
      await ensureIndexes(db);
      return;
    } catch (err) {
      console.error(
        new Date().toISOString(),
        `database not ready (${err.message}); retrying in ${delayMs / 1000}s`,
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
connectWithRetry();

console.log(new Date().toISOString(), "starting", process.env.NODE_ENV, process.env.PORT);

var app = express();

// Rate limits key on the client IP, so behind a reverse proxy every request
// would otherwise share the proxy's IP and drain one bucket for all users. Set
// TRUST_PROXY_HOPS to the number of proxies in front of the API (1 for Caddy).
// Trusting a fixed hop count rather than `true` keeps X-Forwarded-For from being
// spoofable past that point.
app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS ?? 0));

logger.token("safeUrl", (req) => redactQueryToken(req.originalUrl ?? req.url));
app.use(logger(":date[iso] :method :safeUrl :status :response-time ms"));
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, "../public"), { maxAge: "1y", immutable: true }));

// CORS
app.use(function (req, res, next) {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, PUT, POST, PATCH, DELETE, OPTIONS");
  res.header(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Content-Length, X-Requested-With, X-Access-Token",
  );
  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }
  next();
});

// Make our db accessible to our router
app.use(function (req, _res, next) {
  req.db = db;
  next();
});

import recipes from "./routes/recipes.js";
import recipe from "./routes/recipe.js";
import { router as token, tokenCheck } from "./routes/token.js";
import ingredientList from "./routes/ingredientList.js";
import mail from "./routes/mail.js";
import users from "./routes/users.js";

const swaggerDoc = require("../swagger_output.json");
app.use("/docs", swaggerUi.serve, swaggerUi.setup(swaggerDoc));

app.get("/health", async (_req, res) => {
  try {
    await db.ready();
    res.json({ success: true, db: "connected" });
  } catch {
    res.status(503).json({ success: false, db: "disconnected" });
  }
});

const { authLimiter, publicRecipeLimiter, refreshLimiter, limits } = createLimiters();
console.log(
  `[ratelimit] auth=${limits.authLimit} refresh=${limits.refreshLimit} publicRecipe=${limits.publicRecipeLimit} per 15min`,
);

app.use("/mail", authLimiter, mail);
// Refresh cannot share authLimiter's credential-guessing budget — every active
// session refreshes a few times an hour, which would lock out everyone behind
// one IP. See rateLimits.js.
app.use(
  "/token",
  (req, res, next) => {
    const limiter = req.path === "/refresh" ? refreshLimiter : authLimiter;
    limiter(req, res, next);
  },
  token,
);
app.use("/recipe", publicRecipeLimiter, recipe);
app.use(tokenCheck);
app.use("/ingredientList", ingredientList);
app.use("/recipes", recipes);
app.use("/users", users);

// catch 404 and forward to error handler
app.use(function (_req, _res, next) {
  var err = new Error("Not Found");
  err.status = 404;
  next(err);
});

// error handler
app.use(function (err, req, res, _next) {
  const error = req.app.get("env") === "development" ? err : {};
  res.status(err.status || 500).json({ message: err.message, error });
});

export default app;
