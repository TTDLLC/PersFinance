import { Router } from "express";
import {
  archiveCategory,
  confirmCategoryMerge,
  createCategory,
  editCategory,
  listCategories,
  newCategory,
  reorderCategories,
  reviewCategoryMerge,
  updateCategory
} from "../controllers/categories.controller.js";
import { requireAuth } from "../middleware/auth.js";

export const categoriesRoutes = Router();

categoriesRoutes.use(requireAuth);
categoriesRoutes.get("/", listCategories);
categoriesRoutes.get("/new", newCategory);
categoriesRoutes.post("/", createCategory);
categoriesRoutes.post("/reorder", reorderCategories);
categoriesRoutes.post("/merge/review", reviewCategoryMerge);
categoriesRoutes.post("/merge", confirmCategoryMerge);
categoriesRoutes.get("/:id/edit", editCategory);
categoriesRoutes.post("/:id", updateCategory);
categoriesRoutes.post("/:id/archive", archiveCategory);
