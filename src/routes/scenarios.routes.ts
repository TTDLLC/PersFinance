import { Router } from "express";
import type { Request } from "express";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  accounts,
  payees
} from "../db/schema.js";
import { requireAuth } from "../middleware/auth.js";
import { archiveToggleHref } from "../controllers/archiveToggle.js";
import {
  archiveScenarioController,
  createScenarioController,
  listScenariosController,
  newScenarioController,
  updateScenarioController
} from "../controllers/scenarioEditor.controller.js";
import {
  getScenario,
  getScenarioAccountOptions,
} from "../services/scenarios.service.js";
import {
  archiveScenarioCommitment,
  createScenarioCommitment,
  getScenarioCreditDebitSummary,
  getScenarioCommitment,
  isScenarioCommitmentPromotable,
  listScenarioCommitments,
  promoteScenarioCommitment,
  promoteScenarioCommitments,
  updateScenarioCommitment
} from "../services/futureCommitments.service.js";
import { commitmentFrequencies, firstValidationMessage, futureCommitmentSchema } from "../validation/forms.js";

const flashValidationError = (req: Request, error: unknown) => {
  req.flash("error", error instanceof Error ? error.message : "Could not save scenario item.");
};

const normalizeScenarioItemFormBody = (body: Record<string, unknown>) => {
  const kind = body.kind === "transfer" ? "transfer" : "transaction";
  const fromAccountId = typeof body.fromAccountId === "string" ? body.fromAccountId : undefined;
  return {
    ...body,
    kind,
    accountId: kind === "transaction" ? fromAccountId ?? body.accountId : "",
    categoryId: "",
    transferFromAccountId: kind === "transfer" ? fromAccountId ?? body.transferFromAccountId : "",
    transferToAccountId: kind === "transfer" ? body.transferToAccountId : ""
  };
};

const activeAccounts = async () =>
  db
    .select()
    .from(accounts)
    .where(eq(accounts.active, true))
    .orderBy(accounts.name);

const activePayees = async () =>
  db
    .select()
    .from(payees)
    .where(eq(payees.active, true))
    .orderBy(payees.name);

const itemFormData = async () => ({
  accounts: await activeAccounts(),
  payees: await activePayees(),
  frequencies: commitmentFrequencies
});

const parseScenarioItem = (body: unknown) => {
  const parsed = futureCommitmentSchema.safeParse(normalizeScenarioItemFormBody(body as Record<string, unknown>));
  if (!parsed.success) throw new Error(firstValidationMessage(parsed.error));
  if (parsed.data.kind !== "transfer" && !parsed.data.accountId) throw new Error("Scenario item account is required.");
  return parsed.data;
};

const selectedItemIds = (value: unknown) => {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === "string" && value) return [value];
  return [];
};

const promotionMessage = (count: number) => `${count} scenario item${count === 1 ? " was" : "s were"} promoted to Future Commitments.`;

const queryFlag = (value: unknown) => value === "true" || value === "1" || value === "on";

export const scenariosRoutes = Router();

scenariosRoutes.use(requireAuth);
scenariosRoutes.get("/", listScenariosController);
scenariosRoutes.get("/new", newScenarioController);
scenariosRoutes.post("/", createScenarioController);

scenariosRoutes.get("/:id", async (req, res, next) => {
  try {
    const showArchivedItems = queryFlag(req.query.showArchived) || queryFlag(req.query.showAll);
    const scenario = await getScenario(req.params.id);
    if (!scenario) {
      req.flash("error", "Scenario not found.");
      res.redirect("/scenarios");
      return;
    }
    res.render("layout", {
      title: scenario.name,
      view: "scenarios/detail",
      scenario,
      accounts: await getScenarioAccountOptions(scenario.id),
      creditDebitSummary: await getScenarioCreditDebitSummary(scenario.id),
      items: await listScenarioCommitments(scenario.id, { includeInactive: showArchivedItems }),
      showArchivedItems,
      archivedItemsToggleHref: archiveToggleHref(`/scenarios/${scenario.id}`, req.query, showArchivedItems, { aliases: ["showAll"] })
    });
  } catch (error) {
    next(error);
  }
});

scenariosRoutes.get("/:id/edit", async (req, res, next) => {
  try {
    const scenario = await getScenario(req.params.id);
    if (!scenario) {
      req.flash("error", "Scenario not found.");
      res.redirect("/scenarios");
      return;
    }
    res.render("layout", {
      title: "Edit Scenario",
      view: "scenarios/form",
      scenario,
      items: await listScenarioCommitments(scenario.id)
    });
  } catch (error) {
    next(error);
  }
});

scenariosRoutes.post("/:id", updateScenarioController);
scenariosRoutes.post("/:id/archive", archiveScenarioController);

scenariosRoutes.post("/:id/items/promote", async (req, res, next) => {
  try {
    const result = await promoteScenarioCommitments(req.params.id, selectedItemIds(req.body.itemIds));
    if (result.promotedCount > 0) {
      req.flash("success", promotionMessage(result.promotedCount));
    } else {
      req.flash("error", "No selected scenario items were eligible for promotion.");
    }
    res.redirect(`/scenarios/${req.params.id}`);
  } catch (error) {
    req.flash("error", error instanceof Error ? error.message : "Could not promote selected scenario items.");
    res.redirect(`/scenarios/${req.params.id}`);
  }
});

scenariosRoutes.get("/:id/items/new", async (req, res, next) => {
  try {
    const scenario = await getScenario(req.params.id);
    if (!scenario) {
      req.flash("error", "Scenario not found.");
      res.redirect("/scenarios");
      return;
    }
    res.render("layout", {
      title: "Add Scenario Item",
      view: "scenarios/item-form",
      scenario,
      item: {
        startDate: new Date().toISOString().slice(0, 10),
        nextDueDate: new Date().toISOString().slice(0, 10),
        frequency: "monthly",
        active: true
      },
      ...(await itemFormData())
    });
  } catch (error) {
    next(error);
  }
});

scenariosRoutes.post("/:id/items", async (req, res, next) => {
  try {
    const data = parseScenarioItem(req.body);
    await createScenarioCommitment({
      scenarioId: req.params.id,
      ...data
    });
    req.flash("success", "Scenario item added.");
    res.redirect(`/scenarios/${req.params.id}`);
  } catch (error) {
    flashValidationError(req, error);
    res.redirect(`/scenarios/${req.params.id}/items/new`);
  }
});

scenariosRoutes.get("/:id/items/:itemId/edit", async (req, res, next) => {
  try {
    const scenario = await getScenario(req.params.id);
    const item = await getScenarioCommitment(req.params.id, req.params.itemId);
    if (!scenario || !item) {
      req.flash("error", "Scenario item not found.");
      res.redirect(`/scenarios/${req.params.id}`);
      return;
    }
    if (item.includeInBaseline) {
      req.flash("error", "Promoted scenario items must be edited from Future Commitments.");
      res.redirect(`/scenarios/${req.params.id}/items/${req.params.itemId}`);
      return;
    }
    res.render("layout", {
      title: "Edit Scenario Item",
      view: "scenarios/item-form",
      scenario,
      item,
      ...(await itemFormData())
    });
  } catch (error) {
    next(error);
  }
});

scenariosRoutes.get("/:id/items/:itemId", async (req, res, next) => {
  try {
    const scenario = await getScenario(req.params.id);
    const item = await getScenarioCommitment(req.params.id, req.params.itemId);
    if (!scenario || !item) {
      req.flash("error", "Scenario item not found.");
      res.redirect(`/scenarios/${req.params.id}`);
      return;
    }
    res.render("layout", {
      title: "View Scenario Item",
      view: "scenarios/item-form",
      scenario,
      item,
      readOnly: true,
      ...(await itemFormData())
    });
  } catch (error) {
    next(error);
  }
});

scenariosRoutes.post("/:id/items/:itemId", async (req, res, next) => {
  try {
    const existing = await getScenarioCommitment(req.params.id, req.params.itemId);
    if (existing?.includeInBaseline) throw new Error("Promoted scenario items must be edited from Future Commitments.");
    const data = parseScenarioItem(req.body);
    await updateScenarioCommitment(req.params.id, req.params.itemId, data);
    req.flash("success", "Scenario item updated.");
    res.redirect(`/scenarios/${req.params.id}`);
  } catch (error) {
    flashValidationError(req, error);
    res.redirect(`/scenarios/${req.params.id}/items/${req.params.itemId}/edit`);
  }
});

scenariosRoutes.post(
  "/:id/items/:itemId/archive",
  async (req, res, next) => {
    try {
      const existing = await getScenarioCommitment(req.params.id, req.params.itemId);
      if (!existing) {
        req.flash("error", "Scenario item not found.");
        res.redirect(`/scenarios/${req.params.id}`);
        return;
      }
      if (existing.includeInBaseline) {
        req.flash("error", "Promoted scenario items cannot be archived from the scenario.");
      } else {
        const archived = await archiveScenarioCommitment(req.params.id, req.params.itemId);
        req.flash(archived.length ? "success" : "error", archived.length ? "Scenario item archived." : "Scenario item could not be archived.");
      }
      res.redirect(`/scenarios/${req.params.id}`);
    } catch (error) {
      next(error);
    }
  }
);

scenariosRoutes.post("/:id/items/:itemId/promote", async (req, res, next) => {
  try {
    const existing = await getScenarioCommitment(req.params.id, req.params.itemId);
    if (!existing) {
      req.flash("error", "Scenario item not found.");
    } else if (!isScenarioCommitmentPromotable(existing)) {
      req.flash("error", "Scenario item is not eligible for promotion.");
    } else {
      const result = await promoteScenarioCommitment(req.params.id, req.params.itemId);
      req.flash(result.promotedCount ? "success" : "error", result.promotedCount ? promotionMessage(result.promotedCount) : "Scenario item could not be promoted.");
    }
    res.redirect(`/scenarios/${req.params.id}`);
  } catch (error) {
    next(error);
  }
});
