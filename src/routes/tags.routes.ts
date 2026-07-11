import { Router } from "express";
import {
  archiveTag,
  confirmTagMerge,
  createTag,
  deleteTag,
  editTag,
  listTags,
  newTag,
  reviewTagMerge,
  updateTag
} from "../controllers/tags.controller.js";
import { requireAuth } from "../middleware/auth.js";

export const tagsRoutes = Router();

tagsRoutes.use(requireAuth);
tagsRoutes.get("/", listTags);
tagsRoutes.get("/new", newTag);
tagsRoutes.post("/", createTag);
tagsRoutes.post("/merge/review", reviewTagMerge);
tagsRoutes.post("/merge", confirmTagMerge);
tagsRoutes.get("/:id/edit", editTag);
tagsRoutes.post("/:id", updateTag);
tagsRoutes.post("/:id/archive", archiveTag);
tagsRoutes.post("/:id/delete", deleteTag);
