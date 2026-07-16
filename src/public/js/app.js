document.addEventListener("submit", (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  const dangerButton = form.querySelector("button.danger, button[data-confirm]");
  const message = dangerButton?.dataset.confirm || "Continue with this change?";
  if (dangerButton && !window.confirm(message)) {
    event.preventDefault();
  }
});

const formatMoney = (value) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(value || 0));

const formatAccountingMoney = (value) => {
  const numeric = Number(value || 0);
  const formatted = formatMoney(Math.abs(numeric));
  return numeric < 0 ? `(${formatted})` : formatted;
};

const toCents = (value) => Math.round(Number(value || 0) * 100);

const updateReconciliationForm = (form) => {
  const startingCents = toCents(form.dataset.startingBalance);
  const selectedCents = [...form.querySelectorAll("[data-reconcile-transaction]:checked")].reduce(
    (sum, input) => sum + toCents(input.dataset.amount),
    0
  );
  const endingInput = form.querySelector("[data-ending-balance]");
  const endingCents = toCents(endingInput?.value);
  const calculatedCents = startingCents + selectedCents;
  const differenceCents = endingCents - calculatedCents;

  const endingDisplay = form.querySelector("[data-statement-ending]");
  const calculatedDisplay = form.querySelector("[data-calculated-balance]");
  const differenceDisplay = form.querySelector("[data-reconcile-difference]");
  const completeButton = form.querySelector("[data-complete-reconciliation]");

  if (endingDisplay) endingDisplay.textContent = formatMoney(endingCents / 100);
  if (calculatedDisplay) calculatedDisplay.textContent = formatMoney(calculatedCents / 100);
  if (differenceDisplay) {
    differenceDisplay.textContent = formatAccountingMoney(differenceCents / 100);
    differenceDisplay.classList.toggle("positive", differenceCents === 0);
    differenceDisplay.classList.toggle("negative", differenceCents !== 0);
  }
  if (completeButton instanceof HTMLButtonElement) {
    completeButton.disabled = differenceCents !== 0;
  }
};

document.querySelectorAll("[data-reconcile-form]").forEach((form) => {
  const transactionInputs = [...form.querySelectorAll("[data-reconcile-transaction]")];
  let lastClickedTransaction = null;

  updateReconciliationForm(form);
  form.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.matches("[data-reconcile-transaction]")) return;

    if (event.shiftKey && lastClickedTransaction) {
      const lastIndex = transactionInputs.indexOf(lastClickedTransaction);
      const targetIndex = transactionInputs.indexOf(target);
      const rangeStart = Math.min(lastIndex, targetIndex);
      const rangeEnd = Math.max(lastIndex, targetIndex);

      transactionInputs.slice(rangeStart, rangeEnd + 1).forEach((input) => {
        input.checked = target.checked;
      });
      updateReconciliationForm(form);
    }

    lastClickedTransaction = target;
  });
  form.addEventListener("input", () => updateReconciliationForm(form));
  form.addEventListener("change", () => updateReconciliationForm(form));
});

document.querySelectorAll("[data-commitment-kind-form]").forEach((form) => {
  if (form.dataset.readOnly !== undefined) return;

  const syncCommitmentKind = () => {
    const kind = form.querySelector("input[name='kind']:checked")?.value || "transaction";
    const toAccount = form.querySelector("[data-commitment-to-account]");
    if (toAccount instanceof HTMLSelectElement) {
      const transfer = kind === "transfer";
      toAccount.disabled = !transfer;
      toAccount.required = transfer;
      toAccount.closest("label")?.classList.toggle("muted-field", !transfer);
      if (!transfer) toAccount.value = "";
    }
  };

  syncCommitmentKind();
  form.addEventListener("change", (event) => {
    if (event.target instanceof HTMLInputElement && event.target.name === "kind") syncCommitmentKind();
  });
});

document.querySelectorAll("[data-register-entry-form]").forEach((form) => {
  const transactionFields = [...form.querySelectorAll("[data-register-transaction-field]")];
  const transferFields = [...form.querySelectorAll("[data-register-transfer-field]")];
  const transactionSubmitButtons = [...form.querySelectorAll("[data-register-transaction-submit]")];

  const setFieldsEnabled = (fields, enabled) => {
    fields.forEach((field) => {
      field.hidden = !enabled;
      field.classList.toggle("muted-field", !enabled);
      field.querySelectorAll("input, select, textarea").forEach((input) => {
        input.disabled = !enabled;
      });
    });
  };

  const syncRegisterEntryKind = () => {
    const kind = form.querySelector("input[name='entryKind']:checked")?.value || "transaction";
    const transfer = kind === "transfer";
    form.action = transfer ? form.dataset.transferAction : form.dataset.transactionAction;
    setFieldsEnabled(transactionFields, !transfer);
    setFieldsEnabled(transferFields, transfer);
    transactionSubmitButtons.forEach((button) => {
      button.hidden = transfer;
      button.disabled = transfer;
    });
  };

  syncRegisterEntryKind();
  form.addEventListener("change", (event) => {
    if (event.target instanceof HTMLInputElement && event.target.name === "entryKind") syncRegisterEntryKind();
  });
});

document.querySelectorAll("[data-auto-submit-filter]").forEach((form) => {
  form.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement || target instanceof HTMLInputElement)) return;
    if (target.matches("[data-register-status-all]")) {
      form.querySelectorAll("[data-register-status-filter] input[name='status']").forEach((input) => {
        input.checked = target.checked;
      });
    } else if (target.name === "status") {
      const statuses = [...form.querySelectorAll("[data-register-status-filter] input[name='status']")];
      const all = form.querySelector("[data-register-status-all]");
      if (all instanceof HTMLInputElement) all.checked = statuses.every((input) => input.checked);
    }
    form.submit();
  });
});

document.querySelectorAll("[data-merge-selection-form]").forEach((form) => {
  const checkboxes = [...form.querySelectorAll("[data-merge-selection]")];
  const submitButton = form.querySelector("[data-merge-selection-submit]");
  const countText = form.querySelector("[data-merge-selection-count]");

  const syncMergeSelection = () => {
    const selectedCount = checkboxes.filter((input) => input.checked).length;
    if (submitButton instanceof HTMLButtonElement) submitButton.disabled = selectedCount < 2;
    if (countText) {
      countText.textContent =
        selectedCount < 2 ? "Select two or more rows to merge." : `${selectedCount} selected for merge.`;
    }
  };

  checkboxes.forEach((input) => input.addEventListener("change", syncMergeSelection));
  syncMergeSelection();
});

document.querySelectorAll("[data-merge-survivor-name]").forEach((target) => {
  const form = target.closest("form");
  if (!(form instanceof HTMLFormElement)) return;

  const syncSurvivorName = () => {
    const selected = form.querySelector("input[name='survivorId']:checked");
    const name = selected?.closest("label")?.querySelector("[data-merge-survivor-option-name]")?.textContent?.trim();
    if (name) target.textContent = name;
  };

  form.querySelectorAll("input[name='survivorId']").forEach((input) => input.addEventListener("change", syncSurvivorName));
  syncSurvivorName();
});

document.querySelectorAll("[data-scenario-selection-form]").forEach((form) => {
  const checkboxes = [...document.querySelectorAll(`[form="${form.id}"][data-scenario-item-checkbox]`)];
  const toolbar = document.querySelector("[data-scenario-selection-toolbar]");
  const selectAllButton = toolbar?.querySelector("[data-scenario-select-all]");
  const clearButton = toolbar?.querySelector("[data-scenario-clear-selection]");
  const countText = toolbar?.querySelector("[data-scenario-selection-count]");
  const promoteButton = toolbar?.querySelector("[data-scenario-promote-selected]");

  const selectedCount = () => checkboxes.filter((input) => input.checked).length;
  const syncScenarioSelection = () => {
    const count = selectedCount();
    if (countText) countText.textContent = `${count} selected`;
    if (promoteButton instanceof HTMLButtonElement) promoteButton.disabled = count === 0;
  };

  checkboxes.forEach((input) => input.addEventListener("change", syncScenarioSelection));
  selectAllButton?.addEventListener("click", () => {
    checkboxes.forEach((input) => {
      input.checked = true;
    });
    syncScenarioSelection();
  });
  clearButton?.addEventListener("click", () => {
    checkboxes.forEach((input) => {
      input.checked = false;
    });
    syncScenarioSelection();
  });
  form.addEventListener("submit", (event) => {
    const count = selectedCount();
    if (!count) {
      event.preventDefault();
      syncScenarioSelection();
      return;
    }
    const message = `Promote Scenario Items\n\nYou are about to promote ${count} scenario item${count === 1 ? "" : "s"} into Future Commitments.\n\nThese items will become part of your baseline financial plan and will remain visible in this scenario. Future changes must be made from the Future Commitment entries.\n\nPromote ${count} Item${count === 1 ? "" : "s"}?`;
    if (!window.confirm(message)) event.preventDefault();
  });

  syncScenarioSelection();
});

{
  const checkboxes = [...document.querySelectorAll("[data-register-transaction]")];
  let lastChecked = null;
  checkboxes.forEach((input) => {
  input.addEventListener("click", (event) => {
    if (!(event.target instanceof HTMLInputElement)) return;
    if (event.shiftKey && lastChecked) {
      const lastIndex = checkboxes.indexOf(lastChecked);
      const targetIndex = checkboxes.indexOf(event.target);
      const start = Math.min(lastIndex, targetIndex);
      const end = Math.max(lastIndex, targetIndex);
      checkboxes.slice(start, end + 1).forEach((candidate) => {
        candidate.checked = event.target.checked;
      });
    }
    lastChecked = event.target;
  });
  });
}

const importFilterButtons = [...document.querySelectorAll("[data-import-filter]")];
const importPreviewRows = [...document.querySelectorAll("[data-import-preview-row]")];
const importFilterEmpty = document.querySelector("[data-import-filter-empty]");

importFilterButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const filter = button.dataset.importFilter;
    let visibleRows = 0;

    importPreviewRows.forEach((row) => {
      const visible = filter === "all" || row.dataset.importRowState === filter;
      row.hidden = !visible;
      if (visible) visibleRows += 1;
    });

    importFilterButtons.forEach((candidate) => {
      const active = candidate === button;
      candidate.classList.toggle("active", active);
      candidate.setAttribute("aria-pressed", String(active));
    });
    if (importFilterEmpty) importFilterEmpty.hidden = visibleRows !== 0;
  });
});

const categoryRows = [...document.querySelectorAll("[data-category-id][draggable='true']")];
const categorySortStatus = document.querySelector("[data-category-sort-status]");
let draggedCategoryRow = null;

const saveCategoryOrder = async () => {
  if (!categoryRows.length) return;
  const categoryIds = [...document.querySelectorAll("[data-category-id][draggable='true']")].map(
    (row) => row.dataset.categoryId
  );

  if (categorySortStatus) {
    categorySortStatus.textContent = "Saving category order...";
    categorySortStatus.classList.remove("error");
  }

  try {
    const response = await fetch("/categories/reorder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ categoryIds })
    });
    if (!response.ok) throw new Error("Could not save category order.");
    if (categorySortStatus) categorySortStatus.textContent = "Category order saved.";
  } catch (error) {
    if (categorySortStatus) {
      categorySortStatus.textContent = error instanceof Error ? error.message : "Could not save category order.";
      categorySortStatus.classList.add("error");
    }
  }
};

categoryRows.forEach((row) => {
  row.addEventListener("dragstart", () => {
    draggedCategoryRow = row;
    row.classList.add("dragging");
  });

  row.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (!draggedCategoryRow || draggedCategoryRow === row) return;
    row.classList.add("drag-over");
  });

  row.addEventListener("dragleave", () => row.classList.remove("drag-over"));

  row.addEventListener("drop", (event) => {
    event.preventDefault();
    row.classList.remove("drag-over");
    if (!draggedCategoryRow || draggedCategoryRow === row) return;

    const body = row.parentElement;
    const rows = [...body.querySelectorAll("[data-category-id][draggable='true']")];
    const draggedIndex = rows.indexOf(draggedCategoryRow);
    const targetIndex = rows.indexOf(row);
    body.insertBefore(draggedCategoryRow, draggedIndex < targetIndex ? row.nextSibling : row);
    saveCategoryOrder();
  });

  row.addEventListener("dragend", () => {
    row.classList.remove("dragging");
    document.querySelectorAll(".drag-over").forEach((item) => item.classList.remove("drag-over"));
    draggedCategoryRow = null;
  });
});
