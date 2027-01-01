import { moveItem } from '../primitives.js';
import { tabShortClass } from '../tab-label.js';
import { TAB_PLACEMENTS, buildTabCatalog, resolveTopbarTabs, tabLayoutFromRows, tabPlacementOptions as getTabPlacementOptions } from '../extension-core/tabs.js';

function emptyLayout() {
  return { order: [], placements: {} };
}

export const tabsMethods = {
  topbarTabVisible(item) {
    if (!item) return false;
    if (item.core && item.id === 'templates') return this.activeProviderIsText === true;
    if (item.core && item.id === 'quick') return this.quickSettingsVisible === true;
    if (item.core && item.id === 'toasts') {
      return (this.toastHistory?.length || 0) > 0 || (this.activeToasts?.length || 0) > 0;
    }
    if (typeof item.when !== 'function') return true;
    try {
      return Boolean(item.when());
    } catch (error) {
      console.error(`Tab visibility check failed for ${item.id}`, error);
      return false;
    }
  },
  topbarTabActive(tab) {
    if (!tab) return false;
    if (tab.origin === 'left') return this.chatPanelOpen === true && this.sidebarTab === tab.id;
    if (tab.origin === 'right') {
      if (tab.core && tab.id === 'toasts') return this.toastPanelOpen === true;
      if (tab.core && tab.id === 'characters') return this.characterPanelOpen === true;
      if (tab.core && tab.id === 'personas') return this.personaPanelOpen === true;
      return this.rightExtensionPanelId === tab.id;
    }
    if (tab.origin === 'main') return this.activeTab === tab.id;
    return false;
  },
  topbarTabAccessibleLabel(tab) {
    if (!tab) return '';
    if (tab.accessibleLabel) return tab.accessibleLabel;
    if (tab.origin !== 'main') return tab.label;
    return '';
  },
  topbarTabClass(tab) {
    return tab ? tabShortClass(tab.label, tab.shortLabel) : '';
  },
  selectTopbarTab(tab) {
    if (!tab) return;
    if (tab.origin === 'left') {
      this.toggleSidebarTab(tab.id);
      return;
    }
    if (tab.origin === 'right') {
      if (tab.core && tab.id === 'toasts') {
        this.toggleToasts();
        return;
      }
      if (tab.core && tab.id === 'characters') {
        this.toggleCharacters();
        return;
      }
      if (tab.core && tab.id === 'personas') {
        this.togglePersonas();
        return;
      }
      this.toggleExtensionRightPanel(tab.id);
      return;
    }
    if (tab.origin === 'main') this.selectTab(tab.id);
  },
  tabPlacementOptions(item) {
    return getTabPlacementOptions(item);
  },
  selectedRightPanelId() {
    return this.rightPanelOpenId;
  },
  selectRightPanelId(id) {
    this.characterPanelOpen = id === 'characters';
    this.personaPanelOpen = id === 'personas';
    this.toastPanelOpen = id === 'toasts';
    this.rightExtensionPanelId = id && id !== 'characters' && id !== 'personas' && id !== 'toasts' ? id : '';
  },
  pruneUnavailablePanels() {
    const available = this.topbarAvailableTabIds;
    let changed = false;
    if (this.sidebarTab && !available.has(this.sidebarTab)) {
      if (this.chatPanelOpen) this.sidebarTabReturn = this.sidebarTab;
      this.sidebarTab = '';
      this.chatPanelOpen = false;
      changed = true;
    }
    if (this.chatPanelOpen && !this.sidebarTab) {
      this.chatPanelOpen = false;
      changed = true;
    }
    if (this.sidebarTabReturn && available.has(this.sidebarTabReturn) && (!this.chatPanelOpen || !this.sidebarTab)) {
      const blocked = this.isSmallScreen() && this.selectedRightPanelId();
      if (!blocked) {
        if (this.isSmallScreen()) this.selectRightPanelId('');
        this.sidebarTab = this.sidebarTabReturn;
        this.sidebarTabReturn = '';
        this.chatPanelOpen = true;
        changed = true;
      }
    }
    const rightPanel = this.selectedRightPanelId();
    if (rightPanel && !available.has(rightPanel)) {
      this.rightPanelReturn = rightPanel;
      this.selectRightPanelId('');
      changed = true;
    }
    if (this.rightPanelReturn && available.has(this.rightPanelReturn) && !this.selectedRightPanelId()) {
      const blocked = this.isSmallScreen() && this.chatPanelOpen && this.sidebarTab;
      if (!blocked) {
        this.selectRightPanelId(this.rightPanelReturn);
        this.rightPanelReturn = '';
        if (this.isSmallScreen()) this.chatPanelOpen = false;
        changed = true;
      }
    }
    if (changed) this.savePanelState();
    return changed;
  },
  setTopTabPlacement(item, placement) {
    if (!item || item.locked || !TAB_PLACEMENTS.has(placement)) return;
    if (!getTabPlacementOptions(item).some(option => option.id === placement)) return;
    const rows = this.settingsTabCatalog.map(row => ({
      ...row,
      placement: row.id === item.id ? placement : row.placement
    }));
    this.settingsDraft = { ...this.settingsDraft, tabs: tabLayoutFromRows(rows) };
  },
  settingsTabChanged(item) {
    const current = this.settingsTabCatalog.findIndex(row => row.id === item.id);
    const baseline = this.settingsBaselineTabCatalog.find(row => row.id === item.id);
    const baselineIndex = this.settingsBaselineTabCatalog.findIndex(row => row.id === item.id);
    return current !== baselineIndex || !baseline || baseline.placement !== item.placement;
  },
  reorderTopTabs({ from, to }) {
    const rows = [...this.settingsTabCatalog];
    if (!rows[from] || rows[from].locked) return;
    moveItem(rows, from, to);
    const locked = rows.filter(row => row.locked);
    if (locked.length > 0) {
      const rest = rows.filter(row => !row.locked);
      rows.splice(0, rows.length, ...locked, ...rest);
    }
    this.settingsDraft = { ...this.settingsDraft, tabs: tabLayoutFromRows(rows) };
  }
};

export const tabsComputed = {
  rightPanelOpenId() {
    if (this.characterPanelOpen) return 'characters';
    if (this.personaPanelOpen) return 'personas';
    if (this.toastPanelOpen) return 'toasts';
    return this.rightExtensionPanelId || '';
  },
  tabCatalog() {
    return buildTabCatalog(this.topbarExtensionTabs || [], this.uiSettings?.tabs || emptyLayout());
  },
  settingsTabCatalog() {
    return buildTabCatalog(this.topbarExtensionTabs || [], this.settingsDraft?.tabs || this.uiSettings?.tabs || emptyLayout());
  },
  settingsBaselineTabCatalog() {
    return buildTabCatalog(this.topbarExtensionTabs || [], this.settingsBaseline?.tabs || this.uiSettings?.tabs || emptyLayout());
  },
  topbarLayout() {
    return resolveTopbarTabs(this.tabCatalog, {
      smallScreen: this.smallScreen === true,
      mobileMode: this.uiSettings?.mobileTabs || 'dropdown',
      isVisible: item => this.topbarTabVisible(item),
      mobileLogout: this.smallScreen === true
    });
  },
  topbarLeftEntries() {
    return this.topbarLayout.left;
  },
  topbarRightEntries() {
    return this.topbarLayout.right;
  },
  topbarMiddleTabs() {
    return this.topbarLayout.middle;
  },
  dropdownTabs() {
    return this.topbarLayout.dropdown;
  },
  dropdownPlacement() {
    return this.topbarLayout.dropdownPlacement;
  },
  dropdownVisible() {
    return this.topbarLayout.dropdownVisible;
  },
  topbarAvailableTabs() {
    return this.tabCatalog.filter(item => (
      item.kind === 'tab'
      && item.placement !== 'hidden'
      && this.topbarTabVisible(item)
    ));
  },
  topbarAvailableTabIds() {
    return new Set(this.topbarAvailableTabs.map(item => item.id));
  },
  topbarAvailableLeftTabIds() {
    return this.topbarAvailableTabs.filter(item => item.origin === 'left').map(item => item.id);
  }
};

export const tabsWatch = {
  dropdownVisible(visible) {
    if (!visible) this.panelMenuOpen = false;
  },
  topbarAvailableTabIds(ids) {
    if (this.activeTab !== 'temporary' && !ids.has(this.activeTab)) this.activeTab = 'chat';
    if (this.panelStateSettled) this.pruneUnavailablePanels();
  }
};
