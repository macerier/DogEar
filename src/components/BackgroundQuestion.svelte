<script lang="ts">
  import { openCost, questionText, stopCost } from "../lib/state/background";
  import type { AppController } from "../lib/state/controller";
  import { activeProject, activeTab, tabTitles } from "../lib/state/snapshot";

  // Above the terminal of the tab it is about, and only while that one is shown: several tabs
  // can ask, each in its own place, and none takes the keyboard.
  let { app }: { app: AppController } = $props();
  const ui = $derived(app.state);
  const project = $derived(activeProject($ui.snapshot));
  const tab = $derived(activeTab(project));
  const question = $derived(tab ? $ui.asked[tab.id] : undefined);
  const name = $derived(project && tab ? tabTitles(project, $ui.settings?.profiles ?? [])[tab.id] : "");
</script>

{#if tab && question && !$ui.sessionsOpen}
  <div class="question" role="status" data-tab={tab.id}>
    {#if question.ended}
      <p>{name}: the background session has ended. Its conversation can be resumed here.</p>
      <div>
        <button disabled={!!question.answered} onclick={() => void app.resumeEnded(tab.id)}>Resume</button>
      </div>
    {:else}
      <p>{name}: {questionText(question)}</p>
      <div class="choices">
        <button disabled={!!question.answered} onclick={() => void app.openBackground(tab.id)}>Open it</button>
        <span>{openCost(question)}</span>
        <button disabled={!!question.answered} onclick={() => void app.stopAndResume(tab.id)}
          >{question.answered === "stop" ? "Stopping…" : "Stop it and resume here"}</button
        >
        <span>{stopCost(question)}</span>
      </div>
      {#if question.answered === "stop"}
        <p class="stopping">Stopping the session. This can take up to 15 seconds.</p>
      {/if}
    {/if}
  </div>
{/if}

<style>
  .question {
    flex: none;
    padding: 6px 12px 8px;
    background: var(--raised);
    border-bottom: 1px solid var(--line);
    border-left: 3px solid var(--accent);
    overflow-wrap: anywhere;
  }
  p {
    margin: 0 0 4px;
  }
  .choices {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 4px 10px;
    align-items: baseline;
  }
  .choices span {
    color: var(--dim);
  }
  .stopping {
    margin: 4px 0 0;
  }
  button {
    padding: 2px 12px;
    border: 1px solid var(--line);
    border-radius: 4px;
  }
  button:disabled {
    color: var(--dim);
  }
</style>
