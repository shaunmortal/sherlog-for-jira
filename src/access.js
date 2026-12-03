// Rovo hands an action whatever issue key it was given in the chat, so an action answers only about an issue the
// person asking can see in Jira: their own request for it (as the user) has to succeed.

export const NO_ISSUE = 'Open the incident in Jira, or give its issue key.';

/** The issue's own key if the asking user can see it, else a refusal to give instead. */
export async function issueFor(givenKey, requestAsUser) {
  if (!givenKey) return { refusal: NO_ISSUE };
  let res;
  try {
    res = await requestAsUser(givenKey);
  } catch (err) {
    console.error('sherlog access check failed', err);
    return { refusal: `Sherlog could not check your access to ${givenKey}. Try again in a minute.` };
  }
  if (!res.ok) return { refusal: `You can't see ${givenKey} in Jira, or it doesn't exist.` };
  return { issueKey: (await res.json())?.key || givenKey };
}
