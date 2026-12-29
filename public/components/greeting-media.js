export default {
  name: 'GreetingMedia',
  props: {
    images: { type: Array, required: true },
    greetingIndex: { type: Number, required: true }
  },
  computed: {
    root() {
      return this.$root;
    }
  },
  template: `
    <div class="greeting-media" @mousedown.prevent>
      <message-images v-if="images.length" :images="images" :disabled="!root.greetingCanEditImages()" :src-for="root.greetingImageSrc" :show-model="root.visionSupported" show-inline @open="root.openGreetingImage($event)" @toggle-fullsize="root.toggleGreetingImageFullsize(greetingIndex, $event.id)" @toggle-model="root.toggleGreetingImageModelVisible(greetingIndex, $event.id)" @remove="root.removeGreetingImage(greetingIndex, $event.id)" @inline="root.inlineGreetingImage(greetingIndex, $event.id)"></message-images>
      <button type="button" class="btn btn-ghost btn-sm greeting-add-image" :disabled="!root.greetingCanEditImages()" @click="root.triggerGreetingImageUpload">
        <span class="icon icon-attach-image" aria-hidden="true"></span>
        Add image
      </button>
    </div>
  `
};
