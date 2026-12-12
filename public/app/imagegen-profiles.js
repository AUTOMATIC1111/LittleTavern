import {
  ensureImagegenProfiles,
  imagegenProfileEditor,
  selectImagegenProfile,
  startNewImagegenProfile
} from '../imagegen-profile-editor.js';

export const imagegenProfileMethods = {
  async ensureImagegenProfileEditor() {
    try {
      await ensureImagegenProfiles();
    } catch {
      return null;
    }
    if (imagegenProfileEditor.draft) return imagegenProfileEditor;
    const preferred = imagegenProfileEditor.profiles.find(profile => (
      profile.name === (this.uiSettings?.imagegenProfile || '')
    )) || imagegenProfileEditor.profiles[0];
    if (preferred) selectImagegenProfile(preferred.name);
    else startNewImagegenProfile();
    return imagegenProfileEditor;
  },
  async selectImagegenProfileByName(name) {
    const editor = await this.ensureImagegenProfileEditor();
    if (!editor || !name) return false;
    if (!selectImagegenProfile(name)) return false;
    this.persistImagegenProfileSelection(name);
    return true;
  },
  persistImagegenProfileSelection(name) {
    const value = typeof name === 'string' ? name.slice(0, 100) : '';
    if ((this.settingsDraft?.imagegenProfile || '') === value) return;
    this.coreSettingsController.commitValue('imagegenProfile', value)
      .catch(error => this.showError(error.message, 'Profile not saved'));
  }
};
