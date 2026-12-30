import { Router } from 'express';
import { getCoursePrices } from '../lib/coursePrices.js';
import { sendServerError } from '../lib/errors.js';

export const coursePricesRouter = Router();

// GET /api/course-prices — the prices set in the admin panel, for the
// course cards and pages. Public.
coursePricesRouter.get('/', async (req, res) => {
  try {
    res.json(await getCoursePrices());
  } catch (err) {
    sendServerError(res, err, 'coursePrices.get');
  }
});
