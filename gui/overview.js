"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.basename = basename;
exports.sumChanges = sumChanges;
exports.descendantIDs = descendantIDs;
exports.initials = initials;
exports.avatarColor = avatarColor;
const AVATAR_COLORS = [
    "#60a5fa",
    "#a78bfa",
    "#f59e0b",
    "#34d399",
    "#fb7185",
    "#22d3ee",
];
/**
 * @param {string} path
 */
function basename(path) {
    const parts = path.replaceAll("\\", "/").split("/").filter(Boolean);
    return parts[parts.length - 1] ?? path;
}
/**
 * @param {ReadonlyArray<{ additions: number; deletions: number }> | undefined} files
 */
function sumChanges(files) {
    if (!files || files.length === 0)
        return { additions: 0, deletions: 0, files: 0 };
    let additions = 0;
    let deletions = 0;
    for (const file of files) {
        if (Number.isFinite(file.additions))
            additions += file.additions;
        if (Number.isFinite(file.deletions))
            deletions += file.deletions;
    }
    return { additions, deletions, files: files.length };
}
/**
 * The root session and every descendant, found by walking `parentID` links.
 * @param {ReadonlyArray<{ id: string; parentID?: string; parentId?: string }>} sessions
 * @param {string} rootID
 */
function descendantIDs(sessions, rootID) {
    const ids = new Set([rootID]);
    let changed = true;
    while (changed) {
        changed = false;
        for (const session of sessions) {
            const parentID = session.parentID ?? session.parentId;
            if (parentID && ids.has(parentID) && !ids.has(session.id)) {
                ids.add(session.id);
                changed = true;
            }
        }
    }
    return ids;
}
/**
 * @param {string | undefined} value
 */
function initials(value) {
    if (!value)
        return "?";
    const parts = value
        .split(/[^A-Za-z0-9]+/)
        .filter(Boolean)
        .slice(0, 2);
    if (parts.length === 0)
        return "?";
    return parts.map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
}
/**
 * @param {string} id
 */
function avatarColor(id) {
    let hash = 0;
    for (let index = 0; index < id.length; index++) {
        hash = (hash * 31 + id.charCodeAt(index)) | 0;
    }
    return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length] ?? AVATAR_COLORS[0];
}
