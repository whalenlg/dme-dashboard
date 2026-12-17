import { useState } from "react";

// The report windows' "show failures" / "show warnings" boxes (VerdictBoxes
// in FailureTools.jsx draws them): neither ticked, every row; else only
// the rows with a ticked verdict.
export function useVerdictFilter() {
  const [show, setShow] = useState({ FAIL: false, WARN: false });
  const on = show.FAIL || show.WARN;
  return { show, setShow, on, keep: x => !on || !!show[x?.verdict] };
}

// The validator's FAIL: / WARN: lines of a row's detail line
export const verdictLines = detail => (detail ?? '').split(' | ').map(s => s.trim()).filter(s => /^(FAIL|WARN):/.test(s));
