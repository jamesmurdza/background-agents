# Error messages

Find the error you got and click it to see what to do.

## The agent stopped

<details><summary>Time limit reached</summary>

"The agent reached the 25-minute limit."

Your work is saved. Click **Continue** and the agent picks up where it left off. For big tasks, ask for one part at a time.

:::media type="image" file="error-banner.png"
A run that reached the time limit.
:::

</details>

<details><summary>Agent crashed</summary>

"Agent process exited without completing (crashed or killed)"

Click **Continue**. If it crashes again, it may be running out of memory. Ask for less at once, like running one test file instead of all of them.

</details>

<details><summary>Agent didn't start</summary>

"Agent startup timed out"

Nothing was changed. Click **Retry** to send your message again.

</details>

<details><summary>Stopped before it finished</summary>

"The last run stopped before it finished"

We don't know why this run stopped. Use the button in the message, or send your prompt again. If it was a [job](#/jobs), open the run to see the reason.

</details>

<details><summary>Lost connection</summary>

"Lost connection to the agent session"

Only your browser disconnected, and the agent may still be working. Click **Reload** to catch up.

</details>

## Models and API keys

<details><summary>API key rejected</summary>

"… check the API key for this model in Settings"

The model provider didn't accept your key. Replace it in **Settings → LLM Providers**.

</details>

<details><summary>Out of credits</summary>

"… switch to a free model or add credits / an API key"

Your account with the model provider is out of money. Top it up there, or pick another model.

</details>

<details><summary>Can't reach the model</summary>

"… check connectivity and retry"

The sandbox couldn't connect to the model. Try again. If you use a [custom endpoint](#/custom-endpoints), its URL has to work from the public internet, so `localhost` won't.

</details>

<details><summary>Prompt is too long</summary>

The chat is longer than the model can read. Start a new one with less text or smaller files.

</details>

## Git

<details><summary>Push failed</summary>

Your commits are still in the sandbox, but not on GitHub.

- **Git authentication failed:** sign in with GitHub again. Force push won't help.
- **Anything else:** GitHub probably has commits the sandbox doesn't. **Force push** deletes those, so only use it if you don't need them.

</details>

## Not listed?

[Open an issue](https://github.com/jamesmurdza/background-agents/issues/new?template=bug_report.md) with the exact message. Issues are public, so leave out API keys and private code.
