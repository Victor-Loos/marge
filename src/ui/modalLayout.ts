export type WorkflowStep = 1 | 2 | 3;

interface WorkflowNavigation {
  readonly available: readonly WorkflowStep[];
  navigate(step: WorkflowStep): void;
}

export function appendWorkflowSteps(
  container: HTMLElement,
  current: WorkflowStep,
  navigation?: WorkflowNavigation,
) {
  const steps = document.createElement("ol");
  steps.className = "marge-workflow";
  steps.setAttribute("aria-label", "Étapes de l’édition");
  for (const [index, title] of [
    "Configurer",
    "Générer",
    "Vérifier",
  ].entries()) {
    const step = document.createElement("li");
    step.className = "marge-workflow-step";
    if (index + 1 === current) step.setAttribute("aria-current", "step");
    step.dataset.state =
      index + 1 < current
        ? "complete"
        : index + 1 === current
          ? "current"
          : "upcoming";
    const number = document.createElement("span");
    number.className = "marge-workflow-number";
    number.setAttribute("aria-hidden", "true");
    number.textContent = String(index + 1);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "marge-workflow-link";
    const destination = (index + 1) as WorkflowStep;
    button.disabled =
      destination === current || !navigation?.available.includes(destination);
    button.setAttribute("aria-label", `${destination} ${title}`);
    button.append(number, title);
    button.addEventListener("click", () => {
      if (!button.disabled) navigation?.navigate(destination);
    });
    step.append(button);
    steps.append(step);
  }
  container.append(steps);
}

/** Keep the host title and the workflow together without duplicating the current step. */
export function appendWorkflowHeader(
  modal: import("obsidian").Modal,
  title: string,
  current: WorkflowStep,
  navigation?: WorkflowNavigation,
) {
  modal.setTitle(`${title} :`);
  let heading = modal.titleEl.parentElement;
  if (!heading?.classList.contains("marge-modal-heading")) {
    heading = modal.titleEl.ownerDocument.createElement("div");
    heading.className = "marge-modal-heading";
    modal.titleEl.before(heading);
    heading.append(modal.titleEl);
  }
  heading.querySelector(".marge-workflow")?.remove();
  appendWorkflowSteps(heading, current, navigation);
}
