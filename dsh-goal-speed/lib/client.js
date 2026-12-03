(() => {
  // lib/client/i18n.js
  var NS = "dsh-soup";
  var DICT = {
    zh: {
      "explorer.title": "\u{1F4C1} \u8D44\u6E90\u7BA1\u7406\u5668",
      "explorer.label": "\u8D44\u6E90\u7BA1\u7406\u5668",
      "explorer.refresh": "\u5237\u65B0",
      "explorer.refreshTitle": "\u5237\u65B0\uFF08\u4FDD\u6301\u5DF2\u5C55\u5F00\u76EE\u5F55\uFF09",
      "explorer.newFolder": "\u65B0\u5EFA\u6587\u4EF6\u5939",
      "explorer.newFolderTitle": "\u5728\u5F53\u524D\u76EE\u5F55\u65B0\u5EFA\u6587\u4EF6\u5939",
      "explorer.upload": "\u4E0A\u4F20\u6587\u4EF6",
      "explorer.close": "\u5173\u95ED",
      "explorer.closePanel": "\u5173\u95ED\u8D44\u6E90\u7BA1\u7406\u5668",
      "explorer.emptyDir": "\uFF08\u7A7A\u76EE\u5F55\uFF09",
      "explorer.waitCwd": "\u6B63\u5728\u83B7\u53D6\u4F1A\u8BDD\u76EE\u5F55\u2026",
      "explorer.bulkSelected": "\u5DF2\u9009 {n} \u9879 \xB7 \u62D6\u5230\u6587\u4EF6\u5939\u53EF\u79FB\u52A8",
      "explorer.readFail": "\u8BFB\u53D6\u5931\u8D25",
      "explorer.actionFail": "\u5931\u8D25",
      "explorer.uploading": "\u4E0A\u4F20\u4E2D ",
      "explorer.downloading": "\u4E0B\u8F7D\u4E2D ",
      "explorer.uploaded": "\u5DF2\u4E0A\u4F20 {n} \u4E2A\u6587\u4EF6",
      "explorer.overwriteConfirm": "\u6587\u4EF6\u201C{name}\u201D\u5DF2\u5B58\u5728\uFF0C\u662F\u5426\u8986\u76D6\uFF1F",
      "explorer.overwriteTitle": "\u786E\u8BA4\u8986\u76D6",
      "explorer.overwrite": "\u8986\u76D6",
      "explorer.cancel": "\u53D6\u6D88",
      "explorer.filesCount": "{n} \u4E2A\u6587\u4EF6",
      "explorer.filesCountPartial": "{ok}/{total} \u4E2A\u6587\u4EF6",
      "explorer.downloaded": "\u5DF2\u4E0B\u8F7D {n} \u4E2A\u6587\u4EF6",
      "explorer.uploadFail": "\u4E0A\u4F20\u5931\u8D25",
      "explorer.downloadFail": "\u4E0B\u8F7D\u5931\u8D25",
      "explorer.downloadFailWith": "\u4E0B\u8F7D\u5931\u8D25: {reason}",
      "explorer.downloadStart": "\u5DF2\u5F00\u59CB\u4E0B\u8F7D {name}\uFF08\u5927\u6587\u4EF6\uFF0C\u7531\u6D4F\u89C8\u5668\u63A5\u7BA1\uFF09",
      "explorer.renamed": "\u5DF2\u590D\u5236\u8DEF\u5F84",
      "explorer.renameFail": "\u91CD\u547D\u540D\u5931\u8D25",
      "explorer.createFail": "\u521B\u5EFA\u5931\u8D25",
      "explorer.moveIntoSelf": "\u4E0D\u80FD\u628A\u6587\u4EF6\u5939\u79FB\u5165\u81EA\u8EAB: {path}",
      "explorer.hostUnreachable": "\u5BBF\u4E3B\u4E0D\u53EF\u8FBE: {reason}",
      "explorer.hostBadResponse": "\u5BBF\u4E3B\u54CD\u5E94\u89E3\u6790\u5931\u8D25",
      "menu.preview": "\u{1F441} \u9884\u89C8",
      "menu.actions": "\u66F4\u591A\u64CD\u4F5C",
      "menu.open": "\u{1F5A5} \u7528\u7CFB\u7EDF\u6253\u5F00",
      "menu.rename": "\u270E \u91CD\u547D\u540D",
      "menu.trash": "\u{1F5D1} \u79FB\u5230\u5E9F\u7EB8\u7BD3",
      "menu.trashMulti": "\u{1F5D1} \u79FB\u5230\u5E9F\u7EB8\u7BD3 ({n} \u9879)",
      "menu.newFile": "\u{1F4C4} \u65B0\u5EFA\u6587\u4EF6",
      "menu.newFolder": "\u65B0\u5EFA\u6587\u4EF6\u5939",
      "menu.upload": "\u2B06 \u4E0A\u4F20\u6587\u4EF6",
      "menu.copyPath": "\u29C9 \u590D\u5236\u8DEF\u5F84",
      "menu.download": "\u2B07 \u4E0B\u8F7D",
      "menu.deselect": "\u53D6\u6D88\u9009\u62E9",
      "files.tab": "\u9884\u89C8",
      "files.emptyHint": "\u5728\u53F3\u4FA7\u8D44\u6E90\u7BA1\u7406\u5668\u4E2D\u53CC\u51FB\u6216\u53F3\u952E\u300C\u9884\u89C8\u300D\u6587\u4EF6",
      "files.loading": "\u52A0\u8F7D\u4E2D\u2026",
      "files.readFail": "\u8BFB\u53D6\u6587\u4EF6\u5931\u8D25",
      "files.reload": "\u91CD\u8F7D",
      "files.reloadTitle": "\u4ECE\u78C1\u76D8\u91CD\u65B0\u8BFB\u53D6\uFF08\u5237\u65B0\u9884\u89C8\uFF09",
      "files.downloadTitle": "\u4E0B\u8F7D\u5F53\u524D\u6587\u4EF6",
      "files.binary": "\u4E8C\u8FDB\u5236\u6587\u4EF6\uFF08{size}\uFF09\uFF0C\u8BF7\u5728\u8D44\u6E90\u7BA1\u7406\u5668\u4E2D\u7528\u7CFB\u7EDF\u6253\u5F00",
      "files.imageTooLarge": "\u56FE\u7247\u8FC7\u5927\uFF08{size}\uFF0C\u4E0A\u9650 {limit}\uFF09",
      "files.pdfTooLarge": "PDF \u8FC7\u5927\uFF08{size}\uFF0C\u4E0A\u9650 {limit}\uFF09\uFF0C\u8BF7\u7528\u7CFB\u7EDF\u6253\u5F00",
      "files.truncated": "\u6587\u4EF6\u8D85\u8FC7 8 MB\uFF0C\u4EC5\u9884\u89C8\u524D 8 MB\uFF1B\u5B8C\u6574\u5185\u5BB9\u8BF7\u7528\u7CFB\u7EDF\u7F16\u8F91\u5668\u6253\u5F00\u3002",
      "files.edit": "\u7F16\u8F91",
      "files.editTitle": "\u7F16\u8F91\u5F53\u524D\u6587\u672C\u6587\u4EF6",
      "files.preview": "\u9884\u89C8",
      "files.previewTitle": "\u8FD4\u56DE\u9884\u89C8\u6A21\u5F0F",
      "files.save": "\u4FDD\u5B58",
      "files.saveTitle": "\u4FDD\u5B58\u4FEE\u6539\uFF08\u2318S / Ctrl+S\uFF09",
      "files.saving": "\u4FDD\u5B58\u4E2D\u2026",
      "files.saved": "\u5DF2\u4FDD\u5B58",
      "files.cancelEdit": "\u653E\u5F03\u4FEE\u6539",
      "files.unsaved": "\u6709\u672A\u4FDD\u5B58\u4FEE\u6539",
      "files.unsavedConfirm": "\u5F53\u524D\u6587\u4EF6\u6709\u672A\u4FDD\u5B58\u4FEE\u6539\uFF0C\u786E\u8BA4\u653E\u5F03\uFF1F",
      "files.conflictShort": "\u6587\u4EF6\u5728\u5916\u90E8\u88AB\u4FEE\u6539",
      "files.conflict": "\u5176\u4ED6\u7A0B\u5E8F\u4FEE\u6539\u4E86\u78C1\u76D8\u6587\u4EF6\uFF1B\u5F53\u524D\u8349\u7A3F\u4ECD\u4FDD\u7559\u5728\u7F16\u8F91\u5668\u4E2D\uFF0C\u4E0B\u6B21\u81EA\u52A8\u4FDD\u5B58\u4F1A\u8986\u76D6\u78C1\u76D8\u7248\u672C\u3002",
      "files.overwriteConfirm": "\u6587\u4EF6\u5DF2\u88AB\u5176\u4ED6\u7A0B\u5E8F\u4FEE\u6539\u3002\u8981\u7528\u5F53\u524D\u7F16\u8F91\u5185\u5BB9\u8986\u76D6\u78C1\u76D8\u4E0A\u7684\u6700\u65B0\u7248\u672C\u5417\uFF1F",
      "files.notEditable": "\u5F53\u524D\u6587\u4EF6\u7C7B\u578B\u4E0D\u652F\u6301\u7F16\u8F91",
      "files.truncatedEdit": "\u6587\u4EF6\u8D85\u8FC7 8 MB\uFF0C\u5DF2\u622A\u65AD\uFF0C\u4E0D\u80FD\u7F16\u8F91\u4FDD\u5B58\u3002",
      "files.jsonFail": "JSON \u89E3\u6790\u5931\u8D25\uFF0C\u6309\u7EAF\u6587\u672C\u663E\u793A",
      "files.jsonTruncated": "JSON \u6587\u4EF6\u8FC7\u5927\uFF0C\u4EC5\u9884\u89C8\u524D {n} \u4E2A\u5B57\u7B26\uFF1B\u5B8C\u6574\u5185\u5BB9\u8BF7\u7528\u7F16\u8F91\u5668\u6253\u5F00\u3002",
      "files.nbFail": "ipynb \u89E3\u6790\u5931\u8D25\uFF0C\u6309\u7EAF\u6587\u672C\u663E\u793A",
      "files.nbEmpty": "\uFF08\u7A7A\u7B14\u8BB0\u672C\uFF09",
      "files.nbCells": "\u5171 {n} \u4E2A\u5355\u5143\u683C",
      "files.csvTruncated": "\u5171 {total} \u884C\uFF0C\u4EC5\u9884\u89C8\u524D {n} \u884C",
      "files.htmlFrame": "HTML \u9884\u89C8",
      "files.pdfFrame": "PDF \u9884\u89C8",
      "files.pdfLoading": "PDF \u52A0\u8F7D\u4E2D\u2026",
      "files.pdfFail": "PDF \u9884\u89C8\u5931\u8D25: {reason}",
      "files.pdfUnsupported": "\u5F53\u524D\u6D4F\u89C8\u5668\u65E0\u6CD5\u5185\u5D4C\u9884\u89C8 PDF\uFF0C\u8BF7\u53F3\u952E\u7528\u7CFB\u7EDF\u6253\u5F00\u3002",
      "files.nbHtmlOut": "HTML \u8F93\u51FA",
      "speed.label": "\u901F\u5EA6\u5FBD\u6807",
      "speed.waiting": "\u6B63\u5728\u7B49\u5F85\u6A21\u578B",
      "speed.operateFail": "\u64CD\u4F5C\u5931\u8D25"
    },
    en: {
      "explorer.title": "\u{1F4C1} Explorer",
      "explorer.label": "Explorer",
      "explorer.refresh": "Refresh",
      "explorer.refreshTitle": "Refresh (keeps expanded folders)",
      "explorer.newFolder": "New folder",
      "explorer.newFolderTitle": "Create a folder in the current directory",
      "explorer.upload": "Upload files",
      "explorer.close": "Close",
      "explorer.closePanel": "Close explorer",
      "explorer.emptyDir": "(empty)",
      "explorer.waitCwd": "Waiting for the session directory\u2026",
      "explorer.bulkSelected": "{n} selected \xB7 drag onto a folder to move",
      "explorer.readFail": "Failed to read",
      "explorer.actionFail": "Failed",
      "explorer.uploading": "Uploading ",
      "explorer.downloading": "Downloading ",
      "explorer.uploaded": "Uploaded {n} file(s)",
      "explorer.overwriteConfirm": 'The file "{name}" already exists. Overwrite it?',
      "explorer.overwriteTitle": "Confirm overwrite",
      "explorer.overwrite": "Overwrite",
      "explorer.cancel": "Cancel",
      "explorer.filesCount": "{n} file(s)",
      "explorer.filesCountPartial": "{ok}/{total} file(s)",
      "explorer.downloaded": "Downloaded {n} file(s)",
      "explorer.uploadFail": "Upload failed",
      "explorer.downloadFail": "Download failed",
      "explorer.downloadFailWith": "Download failed: {reason}",
      "explorer.downloadStart": "Downloading {name} (large file, handled by the browser)",
      "explorer.renamed": "Path copied",
      "explorer.renameFail": "Rename failed",
      "explorer.createFail": "Create failed",
      "explorer.moveIntoSelf": "Cannot move a folder into itself: {path}",
      "explorer.hostUnreachable": "Host unreachable: {reason}",
      "explorer.hostBadResponse": "Failed to parse host response",
      "menu.preview": "\u{1F441} Preview",
      "menu.actions": "More actions",
      "menu.open": "\u{1F5A5} Open with system",
      "menu.rename": "\u270E Rename",
      "menu.trash": "\u{1F5D1} Move to trash",
      "menu.trashMulti": "\u{1F5D1} Move to trash ({n})",
      "menu.newFile": "\u{1F4C4} New file",
      "menu.newFolder": "New folder",
      "menu.upload": "\u2B06 Upload files",
      "menu.copyPath": "\u29C9 Copy path",
      "menu.download": "\u2B07 Download",
      "menu.deselect": "Clear selection",
      "files.tab": "Preview",
      "files.emptyHint": "Double-click a file (or right-click \u2192 Preview) in the explorer",
      "files.loading": "Loading\u2026",
      "files.readFail": "Failed to read file",
      "files.reload": "Reload",
      "files.reloadTitle": "Re-read from disk (refresh preview)",
      "files.downloadTitle": "Download this file",
      "files.binary": "Binary file ({size}) \u2014 open with the system explorer",
      "files.imageTooLarge": "Image too large ({size}, limit {limit})",
      "files.pdfTooLarge": "PDF too large ({size}, limit {limit}) \u2014 open with the system viewer",
      "files.truncated": "File exceeds 8 MB \u2014 showing the first 8 MB; open in a system editor for the full content.",
      "files.edit": "Edit",
      "files.editTitle": "Edit this text file",
      "files.preview": "Preview",
      "files.previewTitle": "Back to preview mode",
      "files.save": "Save",
      "files.saveTitle": "Save changes (\u2318S / Ctrl+S)",
      "files.saving": "Saving\u2026",
      "files.saved": "Saved",
      "files.cancelEdit": "Discard changes",
      "files.unsaved": "Unsaved changes",
      "files.unsavedConfirm": "This file has unsaved changes. Discard them?",
      "files.conflictShort": "Changed outside the editor",
      "files.conflict": "Another program changed the file on disk. Your draft is preserved here, and the next auto-save will overwrite the disk version.",
      "files.overwriteConfirm": "The file was changed externally. Overwrite the latest disk version with your current editor content?",
      "files.notEditable": "Editing is not supported for this file type",
      "files.truncatedEdit": "The file exceeds 8 MB and was truncated, so it cannot be safely edited.",
      "files.jsonFail": "JSON parse failed \u2014 shown as plain text",
      "files.jsonTruncated": "JSON file is too large \u2014 showing the first {n} characters; open the full content in an editor.",
      "files.nbFail": "ipynb parse failed \u2014 shown as plain text",
      "files.nbEmpty": "(empty notebook)",
      "files.nbCells": "{n} cells",
      "files.csvTruncated": "{total} rows \u2014 showing the first {n}",
      "files.htmlFrame": "HTML preview",
      "files.pdfFrame": "PDF preview",
      "files.pdfLoading": "Loading PDF\u2026",
      "files.pdfFail": "PDF preview failed: {reason}",
      "files.pdfUnsupported": "This browser cannot embed PDF previews \u2014 right-click and open with the system viewer.",
      "files.nbHtmlOut": "HTML output",
      "speed.label": "Speed badge",
      "speed.waiting": "Waiting for the model",
      "speed.operateFail": "Action failed"
    }
  };

  // lib/client/rpc.js
  function hostBase({ location = globalThis.location } = {}) {
    const origin = location && location.origin;
    return origin !== void 0 && origin !== "null" && origin !== "" ? origin : "http://dsh.internal";
  }
  function createRpc({ translate, location = globalThis.location, fetchImpl = globalThis.fetch }) {
    return function rpc(action, args) {
      return fetchImpl(new URL("/api/goal-speed", hostBase()), {
        method: "POST",
        headers: { "content-type": "application/json", "x-goal-speed": "1" },
        body: JSON.stringify({ action, args: args || {} })
      }).then((response) => response.json().catch(() => ({ ok: false, error: translate("explorer.hostBadResponse") }))).catch((error) => ({ ok: false, error: translate("explorer.hostUnreachable", { reason: String(error?.message || error) }) }));
    };
  }
  if (typeof window !== "undefined") window.__DSH_SOUP_RPC__ = { createRpc };

  // lib/client/speed-badge.js
  function createSpeedBadge({ React, T, rpc, getTimerRef }) {
    var create = React.createElement;
    function SpeedBadge(props) {
      var sessionId = props && props.sessionId;
      var useSessions = props && props.useSessions;
      var fallbackId = useSessions ? useSessions(function(list) {
        var ids = list && list.ids;
        return ids && ids.length === 1 ? ids[0] : void 0;
      }) : void 0;
      if (!sessionId) sessionId = fallbackId;
      var st = React.useState(function() {
        return { phase: "idle" };
      });
      var status = st[0];
      var setStatus = st[1];
      var dt = React.useState(function() {
        return { dots: 1 };
      });
      var dots = dt[0].dots;
      var setDots = dt[1];
      React.useEffect(function() {
        var timerRef = getTimerRef();
        if (!timerRef) return;
        var stop = timerRef.interval(function() {
          setDots(function(prev) {
            return prev >= 3 ? 1 : prev + 1;
          });
        }, 400);
        return function() {
          stop();
        };
      }, []);
      React.useEffect(function() {
        if (!sessionId) return;
        var timerRef = getTimerRef();
        if (!timerRef) return;
        var cancelled = false;
        var poll = function() {
          rpc("speed-status", { sessionId }).then(function(res) {
            if (!cancelled && res && res.ok) setStatus(res);
          }).catch(function() {
          });
        };
        poll();
        var stop = timerRef.interval(poll, 300);
        return function() {
          cancelled = true;
          stop();
        };
      }, [sessionId]);
      if (!status || status.phase === "idle" || status.phase === "done") {
        return create("span", { className: "dsh-soup-speed", style: { display: "none" }, "data-phase": "idle" });
      }
      if (status.phase === "waiting") {
        return create("span", {
          className: "dsh-soup-speed",
          style: {
            display: "inline-flex",
            alignItems: "center",
            fontSize: "12px",
            fontWeight: 400,
            color: "var(--dsw-alias-label-caption)",
            whiteSpace: "nowrap"
          }
        }, T("speed.waiting") + "...".slice(0, dots));
      }
      var tps = status.tps || 0;
      var bg = tps >= 50 ? "#53b3cb" : tps >= 30 ? "#9bc53d" : tps >= 15 ? "#f9c22e" : "#e01a4f";
      var children = [
        create(
          "span",
          {
            key: "tok",
            style: {
              display: "inline-flex",
              alignItems: "center",
              gap: "3px",
              color: "var(--dsw-alias-label-caption)",
              fontSize: "11px"
            }
          },
          create(
            "svg",
            {
              width: "10",
              height: "10",
              viewBox: "0 0 10 10",
              fill: "none",
              stroke: "currentColor",
              strokeWidth: "1.2",
              strokeLinecap: "round",
              strokeLinejoin: "round"
            },
            create("line", { x1: "5", y1: "1.5", x2: "5", y2: "8.5" }),
            create("polyline", { points: "2 6 5 8.5 8 6" })
          ),
          String(Math.round(status.tokens || 0))
        )
      ];
      if (tps > 0) {
        children.push(create("span", {
          key: "pill",
          style: {
            padding: "1px 6px",
            borderRadius: "4px",
            background: bg,
            color: "#fff",
            fontSize: "11px",
            fontWeight: 500
          }
        }, tps.toFixed(1) + " t/s"));
      }
      return create("span", {
        className: "dsh-soup-speed",
        style: { display: "inline-flex", alignItems: "center", gap: "6px", whiteSpace: "nowrap" }
      }, children);
    }
    return SpeedBadge;
  }
  if (typeof window !== "undefined") window.__DSH_SOUP_SPEED_BADGE__ = { createSpeedBadge };

  // lib/client/goal-bar.js
  function createGoalBar({ React, create, T }) {
    var GOAL_PHASE_LABELS = {
      active: "phase.active",
      paused: "phase.paused",
      blocked: "phase.blocked"
    };
    function goalIcon(children) {
      return create("svg", {
        width: 14,
        height: 14,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 2,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": true
      }, children);
    }
    var ICON_GOAL = goalIcon([
      create("circle", { key: "a", cx: "12", cy: "12", r: "10" }),
      create("circle", { key: "b", cx: "12", cy: "12", r: "6" }),
      create("circle", { key: "c", cx: "12", cy: "12", r: "2", fill: "currentColor", stroke: "none" })
    ]);
    var ICON_PAUSE = goalIcon([
      create("rect", { key: "a", x: "6", y: "4", width: "4", height: "16", rx: "1", fill: "currentColor", stroke: "none" }),
      create("rect", { key: "b", x: "14", y: "4", width: "4", height: "16", rx: "1", fill: "currentColor", stroke: "none" })
    ]);
    var ICON_PLAY = goalIcon([
      create("path", { key: "p", d: "M6 4l14 8-14 8V4z", fill: "currentColor", stroke: "none" })
    ]);
    var ICON_EDIT = goalIcon([
      create("path", { key: "a", d: "M12 20h9" }),
      create("path", { key: "b", d: "M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" })
    ]);
    var ICON_CHECK = goalIcon([
      create("polyline", { key: "a", points: "20 6 9 17 4 12" })
    ]);
    var ICON_CLOSE = goalIcon([
      create("line", { key: "a", x1: "18", y1: "6", x2: "6", y2: "18" }),
      create("line", { key: "b", x1: "6", y1: "6", x2: "18", y2: "18" })
    ]);
    var ICON_TRASH = goalIcon([
      create("polyline", { key: "a", points: "3 6 5 6 21 6" }),
      create("path", { key: "b", d: "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" }),
      create("path", { key: "c", d: "M10 11v6" }),
      create("path", { key: "d", d: "M14 11v6" }),
      create("path", { key: "e", d: "M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" })
    ]);
    function GoalBar(props) {
      var goal = props.goal;
      var roundsStarted = props.roundsStarted;
      var onEdit = props.onEdit;
      var onPause = props.onPause;
      var onResume = props.onResume;
      var onClear = props.onClear;
      var t = props.t || function(k) {
        return k;
      };
      var editing = React.useState(false);
      var draft = React.useState("");
      var pending = React.useState(false);
      var actionError = React.useState(null);
      var clearedGoalId = React.useState(null);
      var pendingRef = React.useRef(false);
      var textareaRef = React.useRef(null);
      var goalId = goal ? goal.id : void 0;
      React.useEffect(function() {
        editing[1](false);
        actionError[1](null);
        clearedGoalId[1](null);
      }, [goalId]);
      React.useEffect(function() {
        var input = textareaRef.current;
        if (!input) return;
        input.style.height = "auto";
        input.style.height = Math.max(64, input.scrollHeight) + "px";
      }, [draft[0], editing[0]]);
      function runAction(action) {
        if (pendingRef.current) return Promise.resolve(void 0);
        pendingRef.current = true;
        pending[1](true);
        actionError[1](null);
        return Promise.resolve().then(function() {
          return action();
        }).then(function(result) {
          pendingRef.current = false;
          pending[1](false);
          if (!result || !result.ok) {
            var err = result && result.error ? result.error.message + " (" + result.error.code + ")" : T("speed.operateFail");
            actionError[1](err);
          }
          return result;
        }).catch(function(e) {
          pendingRef.current = false;
          pending[1](false);
          actionError[1](String(e && e.message || e));
        });
      }
      function handleSave() {
        var trimmed = draft[0].trim();
        if (trimmed === "") return;
        runAction(function() {
          return onEdit(trimmed);
        }).then(function(result) {
          if (result && result.ok) {
            editing[1](false);
          }
        });
      }
      function handleClear() {
        if (!goal) return;
        var clearedId = goal.id;
        runAction(onClear).then(function(result) {
          if (result && result.ok) clearedGoalId[1](clearedId);
        });
      }
      function openEdit() {
        if (!goal) return;
        draft[1](goal.objective);
        editing[1](true);
      }
      function iconBtn(label, onClick, iconNode, disabled) {
        return create("button", {
          type: "button",
          title: label,
          "aria-label": label,
          className: "dsh-goal-btn",
          disabled: disabled === true || pending[0],
          onClick: function() {
            void onClick();
          }
        }, iconNode);
      }
      if (goal === void 0 || goal === null || goal.phase === "complete" || goal.id === clearedGoalId[0]) return null;
      if (editing[0]) {
        return create(
          "div",
          { className: "dsh-goal-dock", "data-goal-bar": "" },
          create(
            "div",
            { className: "dsh-goal-bar" },
            create(
              "div",
              { className: "dsh-goal-head" },
              create("span", { className: "dsh-goal-glyph" }, ICON_GOAL),
              create("span", { className: "dsh-goal-label" }, t(GOAL_PHASE_LABELS[goal.phase] || "phase.active")),
              actionError[0] !== null && create("span", { className: "dsh-goal-error", role: "alert" }, actionError[0]),
              create(
                "div",
                { className: "dsh-goal-actions" },
                iconBtn(t("action.save"), handleSave, ICON_CHECK, draft[0].trim() === ""),
                iconBtn(t("action.cancel"), function() {
                  editing[1](false);
                }, ICON_CLOSE)
              )
            ),
            create("textarea", {
              className: "dsh-goal-input",
              ref: textareaRef,
              "aria-label": t("objective.aria"),
              value: draft[0],
              autoFocus: true,
              onChange: function(e) {
                draft[1](e.target.value);
              },
              onKeyDown: function(e) {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void handleSave();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  editing[1](false);
                }
              }
            })
          )
        );
      }
      var title = goal.phase === "blocked" && goal.blockedReason ? goal.blockedReason.message : void 0;
      var rounds = roundsStarted !== void 0 && goal.maxGoalRounds !== void 0 ? roundsStarted + "/" + goal.maxGoalRounds : void 0;
      return create(
        "div",
        { className: "dsh-goal-dock", "data-goal-bar": "" },
        create(
          "div",
          { className: "dsh-goal-bar", title: title || "" },
          create(
            "div",
            { className: "dsh-goal-head" },
            create("span", { className: "dsh-goal-glyph" }, ICON_GOAL),
            create("span", { className: "dsh-goal-label" }, t(GOAL_PHASE_LABELS[goal.phase] || "phase.active")),
            rounds !== void 0 && create("span", { className: "dsh-goal-rounds" }, rounds),
            actionError[0] !== null && create("span", { className: "dsh-goal-error", role: "alert" }, actionError[0]),
            create(
              "div",
              { className: "dsh-goal-actions" },
              goal.phase === "active" && iconBtn(t("action.pause"), function() {
                return runAction(onPause);
              }, ICON_PAUSE),
              goal.phase === "paused" && iconBtn(t("action.resume"), function() {
                return runAction(onResume);
              }, ICON_PLAY),
              iconBtn(t("action.edit"), openEdit, ICON_EDIT),
              iconBtn(t("action.clear"), handleClear, ICON_TRASH)
            )
          ),
          create("div", { className: "dsh-goal-objective" }, goal.objective)
        )
      );
    }
    function GoalDock(props) {
      var projection = props.useProjection("goal");
      var goal = projection === void 0 ? void 0 : projection === null ? null : projection.goal;
      return create(GoalBar, {
        goal,
        roundsStarted: projection === void 0 || projection === null ? void 0 : projection.roundsStarted,
        onEdit: props.onEdit,
        onPause: props.onPause,
        onResume: props.onResume,
        onClear: props.onClear,
        t: props.t
      });
    }
    return { GoalBar, GoalDock };
  }
  if (typeof window !== "undefined") window.__DSH_SOUP_GOAL_BAR__ = { createGoalBar };

  // lib/client.min.js
  window.__ModuleLoader__.load({
    id: "dsh-goal-speed",
    factory: (require2) => {
      var module = { exports: {} };
      var exports = module.exports;
      Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
      var React = require2("react");
      var create = React.createElement;
      var inject = ["slots", "layout", "timer", "sessions", "locale", "remote", "remote.goals"];
      var T = function(key, params) {
        return key;
      };
      var timerRef = null;
      var rpc = createRpc({ translate: function(key, params) {
        return T(key, params);
      } });
      var SpeedBadge = createSpeedBadge({
        React,
        T: function(key, params) {
          return T(key, params);
        },
        rpc,
        getTimerRef: function() {
          return timerRef;
        }
      });
      var goalParts = createGoalBar({
        React,
        create,
        T: function(key, params) {
          return T(key, params);
        }
      });
      var GoalDock = goalParts.GoalDock;
      function apply(ctx) {
        var slots = ctx.slots;
        timerRef = ctx.timer;
        var sessions = ctx.sessions;
        var remoteGoals = ctx.remote.goals;
        var disposers = [];
        if (ctx.locale && typeof ctx.locale.register === "function") {
          ctx.effect(function() {
            return ctx.locale.register(NS, DICT);
          }, "dsh-goal-speed: dictionaries");
          if (typeof ctx.locale.bind === "function") T = ctx.locale.bind(NS);
        }
        function refOf(sessionId) {
          try {
            var binding = sessions.binding(sessionId);
            var face = binding && binding.session && binding.session.projections && binding.session.projections.faceOf("goal");
            var snapshot = face && face.getSnapshot();
            if (snapshot && snapshot.goal) {
              return { id: snapshot.goal.id, revision: snapshot.goal.revision };
            }
          } catch (e) {
          }
          return void 0;
        }
        var noCurrentGoal = {
          ok: false,
          error: { code: "no-current-goal", message: "no current goal to mutate", details: {} }
        };
        slots.inject("conversation.input.dock", function() {
          disposers.push(slots.register(
            {
              name: "conversation.input.dock",
              id: "goal",
              order: 10,
              priority: -1,
              locale: "goal",
              inject: function(sessionId) {
                return {
                  onEdit: function(objective) {
                    var ref = refOf(sessionId);
                    if (ref === void 0) return Promise.resolve(noCurrentGoal);
                    return remoteGoals.edit(sessionId, ref, { objective });
                  },
                  onPause: function() {
                    var ref = refOf(sessionId);
                    if (ref === void 0) return Promise.resolve(noCurrentGoal);
                    return remoteGoals.pause(sessionId, ref);
                  },
                  onResume: function() {
                    var ref = refOf(sessionId);
                    if (ref === void 0) return Promise.resolve(noCurrentGoal);
                    return remoteGoals.resume(sessionId, ref);
                  },
                  onClear: function() {
                    var ref = refOf(sessionId);
                    if (ref === void 0) return Promise.resolve(noCurrentGoal);
                    return remoteGoals.clear(sessionId, ref);
                  }
                };
              }
            },
            function(props) {
              return create(GoalDock, props);
            }
          ));
          slots.inject("conversation.session.header.actions", function() {
            disposers.push(slots.register(
              {
                name: "conversation.session.header.actions",
                id: "dsh-speed-badge",
                order: 10,
                locale: NS,
                label: function() {
                  return T("speed.label");
                }
              },
              function(props) {
                return create(SpeedBadge, props);
              }
            ));
          });
        });
        ctx.effect(
          function() {
            return function() {
              disposers.forEach(function(d) {
                try {
                  d();
                } catch (e) {
                }
              });
            };
          },
          "dsh-goal-speed: goal bar + speed badge"
        );
      }
      exports.apply = apply;
      exports.inject = inject;
      return module.exports;
    }
  });
})();
