import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CornerDownLeft, CornerDownRight, FileText, Search, X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useFeaturePermissions } from '../hooks/useFeaturePermissions';
import { PRIORITY_NAV, usePriorityNavFilter, navLabel } from '../hooks/usePriorityNav';
import { buildNavEntries, highlightRanges, searchNav, type NavEntry, type NavPage } from '../utils/navSearch';

/**
 * Header search over application pages (never business data). It searches what
 * the user's menus already offer: the top navbar's visible tabs, the drawer
 * items Layout passes in, and the in-page sections those pages permit.
 */

const NARROW_QUERY = '(max-width: 760px)';

function useIsNarrow(): boolean {
    return useSyncExternalStore(
        onChange => {
            const mq = window.matchMedia(NARROW_QUERY);
            mq.addEventListener('change', onChange);
            return () => mq.removeEventListener('change', onChange);
        },
        () => window.matchMedia(NARROW_QUERY).matches,
        () => false,
    );
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function Highlighted({ text, query }: { text: string; query: string }) {
    const parts: ReactNode[] = [];
    let at = 0;
    for (const [start, end] of highlightRanges(text, query)) {
        if (start > at) parts.push(text.slice(at, start));
        parts.push(<mark key={start} className="gns-mark">{text.slice(start, end)}</mark>);
        at = end;
    }
    parts.push(text.slice(at));
    return <>{parts}</>;
}

interface PanelBox { top: number; left: number; width: number; maxHeight: number }

/** Where the floating panel goes: under the field, right-aligned, inside the viewport. */
function panelBoxFor(field: HTMLElement | null): PanelBox | null {
    const r = field?.getBoundingClientRect();
    if (!r) return null;
    const width = Math.min(Math.max(r.width, 340), window.innerWidth - 16);
    const left = Math.min(Math.max(8, r.right - width), window.innerWidth - width - 8);
    const top = r.bottom + 6;
    return { top, left, width, maxHeight: Math.max(160, Math.min(420, window.innerHeight - top - 16)) };
}

export default function GlobalNavSearch({ pages }: { pages: NavPage[] }) {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const location = useLocation();
    const { userRole, permissions, hasPlanScreen } = useAuth();
    const can = useFeaturePermissions();
    const isNavVisible = usePriorityNavFilter();
    const isNarrow = useIsNarrow();
    const listId = useId();

    const [query, setQuery] = useState('');
    const [open, setOpen] = useState(false);          // suggestion panel requested
    const [expanded, setExpanded] = useState(false);  // narrow screens: search sheet shown
    const [active, setActive] = useState(0);
    const [box, setBox] = useState<PanelBox | null>(null);

    const fieldRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const clearTimer = useRef<number | undefined>(undefined);

    // The top navbar comes first so its labels (what people see most) lead; the
    // drawer's names for the same page stay searchable as aliases.
    const results = query.trim()
        ? searchNav(query, buildNavEntries(
            [...PRIORITY_NAV.filter(isNavVisible).map(i => ({ path: i.path, label: navLabel(i) })), ...pages],
            { can, userRole, hasPlanScreen, permissions },
        ))
        : [];
    const showPanel = open && query.trim().length > 0;
    const activeIndex = Math.min(active, Math.max(0, results.length - 1));
    const optionId = (i: number) => `${listId}-opt-${i}`;

    const openPanel = () => {
        if (!isNarrow) setBox(panelBoxFor(fieldRef.current));
        setOpen(true);
    };

    const close = (collapse = true) => {
        setOpen(false);
        if (collapse) setExpanded(false);
    };

    // Keep the floating panel attached to the field while the page scrolls/resizes.
    useEffect(() => {
        if (!showPanel || isNarrow) return;
        const onMove = () => setBox(panelBoxFor(fieldRef.current));
        window.addEventListener('resize', onMove);
        window.addEventListener('scroll', onMove, true);
        return () => {
            window.removeEventListener('resize', onMove);
            window.removeEventListener('scroll', onMove, true);
        };
    }, [showPanel, isNarrow]);

    // Ctrl+K / ⌘K focuses the search from anywhere in the app.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return;
            e.preventDefault();
            if (isNarrow) { setExpanded(true); return; } // the sheet's input autofocuses
            inputRef.current?.focus();
            inputRef.current?.select();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isNarrow]);

    // Keep the highlighted suggestion in view during arrow-key navigation.
    useEffect(() => {
        if (!showPanel) return;
        listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    }, [activeIndex, showPanel]);

    useEffect(() => () => window.clearTimeout(clearTimer.current), []);

    const go = (entry: NavEntry) => {
        const [path, hash] = entry.to.split('#');
        const samePage = location.pathname === path;
        navigate(entry.to);
        // Pages switch tabs on 'hashchange'; a router navigation within the same
        // page doesn't fire one, so announce it. The page still checks the tab's
        // permission before switching (useHashTab).
        if (samePage && hash) window.setTimeout(() => window.dispatchEvent(new HashChangeEvent('hashchange')), 0);
        close();
        inputRef.current?.blur();
        // Clear once the panel has faded, so it doesn't empty mid-animation.
        window.clearTimeout(clearTimer.current);
        clearTimer.current = window.setTimeout(() => setQuery(''), 160);
    };

    const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
        const handled = () => { e.preventDefault(); e.stopPropagation(); };
        switch (e.key) {
            case 'ArrowDown':
            case 'ArrowUp': {
                handled();
                if (!showPanel) { if (query.trim()) openPanel(); return; }
                if (!results.length) return;
                const step = e.key === 'ArrowDown' ? 1 : -1;
                setActive((activeIndex + step + results.length) % results.length);
                return;
            }
            case 'Enter':
                // Also keeps page shortcuts (e.g. POS Ctrl+Enter checkout) from firing.
                handled();
                if (showPanel && results[activeIndex]) go(results[activeIndex].entry);
                return;
            case 'Escape':
                handled();
                if (showPanel) close(false);
                else if (query) setQuery('');
                else { close(); inputRef.current?.blur(); }
                return;
        }
    };

    const field = (autoFocus: boolean) => (
        <div ref={fieldRef} className="gns-field">
            <Search size={16} aria-hidden="true" className="gns-field-icon" />
            <input
                ref={inputRef}
                type="text"
                className="gns-input"
                placeholder={t('common.search_pages')}
                aria-label={t('common.search_pages')}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={showPanel}
                aria-controls={listId}
                aria-activedescendant={showPanel && results.length ? optionId(activeIndex) : undefined}
                autoComplete="off"
                spellCheck={false}
                autoFocus={autoFocus}
                value={query}
                onChange={e => {
                    window.clearTimeout(clearTimer.current);
                    setQuery(e.target.value);
                    setActive(0);
                    openPanel();
                }}
                onFocus={() => { if (query.trim()) openPanel(); }}
                onBlur={() => close()}
                onKeyDown={onKeyDown}
            />
            {query ? (
                <button
                    type="button"
                    className="gns-clear"
                    aria-label={t('common.clear_search')}
                    // Mouse shortcut only: Escape clears from the keyboard, so Tab
                    // moves on to the next header control.
                    tabIndex={-1}
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => { setQuery(''); inputRef.current?.focus(); }}
                >
                    <X size={14} />
                </button>
            ) : (
                !isNarrow && <kbd className="gns-kbd" aria-hidden="true">{isMac ? '⌘K' : 'Ctrl K'}</kbd>
            )}
        </div>
    );

    const panel = (
        <div
            className={`gns-panel themed-scroll${isNarrow ? ' gns-panel--sheet' : ''}`}
            data-open={showPanel}
            style={!isNarrow && box ? { top: box.top, left: box.left, width: box.width, maxHeight: box.maxHeight } : undefined}
            // Keep focus in the input while clicking or scrolling the list.
            onMouseDown={e => e.preventDefault()}
        >
            <div ref={listRef} id={listId} role="listbox" aria-label={t('common.search_pages')}>
                {results.map(({ entry, matchedAlias }, i) => {
                    const meta = [entry.parentLabel, matchedAlias]
                        .filter((v, k, all): v is string => !!v && all.findIndex(o => o?.toLowerCase() === v.toLowerCase()) === k)
                        .join(' · ');
                    return (
                    <div
                        key={entry.to}
                        id={optionId(i)}
                        role="option"
                        aria-selected={i === activeIndex}
                        className="gns-option"
                        onMouseMove={() => { if (i !== activeIndex) setActive(i); }}
                        onClick={() => go(entry)}
                    >
                        {entry.kind === 'section'
                            ? <CornerDownRight size={15} className="gns-option-icon" aria-hidden="true" />
                            : <FileText size={15} className="gns-option-icon" aria-hidden="true" />}
                        <span className="gns-option-text">
                            <span className="gns-option-label"><Highlighted text={entry.label} query={query} /></span>
                            {meta && <span className="gns-option-meta">{meta}</span>}
                        </span>
                        <CornerDownLeft size={14} className="gns-option-enter" aria-hidden="true" />
                    </div>
                    );
                })}
            </div>
            {results.length === 0 && <div className="gns-empty">{t('common.no_pages_found')}</div>}
            <div className="gns-sr-only" role="status" aria-live="polite">
                {showPanel ? (results.length ? t('common.pages_found', { count: results.length }) : t('common.no_pages_found')) : ''}
            </div>
        </div>
    );

    if (isNarrow) {
        return (
            <div className="gns">
                <button
                    type="button"
                    className="gns-trigger"
                    aria-label={t('common.search_pages')}
                    aria-haspopup="dialog"
                    aria-expanded={expanded}
                    onClick={() => setExpanded(true)}
                >
                    <Search size={18} />
                </button>
                {expanded && createPortal(
                    <>
                        <div className="gns-backdrop" onMouseDown={() => close()} />
                        <div className="gns-sheet" role="dialog" aria-label={t('common.search_pages')}>
                            {field(true)}
                            {panel}
                        </div>
                    </>,
                    document.body,
                )}
            </div>
        );
    }

    return (
        <div className="gns">
            {field(false)}
            {createPortal(panel, document.body)}
        </div>
    );
}
