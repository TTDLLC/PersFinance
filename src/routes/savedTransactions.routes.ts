import { Router } from "express";
import {
  deleteSavedTransaction,
  editSavedTransaction,
  enterSavedTransaction,
  updateSavedTransaction
} from "../controllers/savedTransactions.controller.js";
import { requireAuth } from "../middleware/auth.js";

export const savedTransactionsRoutes = Router();

savedTransactionsRoutes.use(requireAuth);
savedTransactionsRoutes.get("/:id/enter", enterSavedTransaction);
savedTransactionsRoutes.get("/:id/edit", editSavedTransaction);
savedTransactionsRoutes.post("/:id", updateSavedTransaction);
savedTransactionsRoutes.post("/:id/delete", deleteSavedTransaction);

