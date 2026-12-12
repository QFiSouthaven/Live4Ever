import { useState, useEffect } from 'react';

export class PhraseManager {
  constructor() {
    this.phrases = JSON.parse(localStorage.getItem('phrases')) || [];
    this.currentIndex = 0;
    this.intervalId = null;
    this.displayDurationMs = 3000; // Default display duration in milliseconds
    this.soundEnabled = true; // Default sound enabled
    this.rotationIntervalMs = 15000; // Default rotation interval in milliseconds

    this.init();
  }

  init() {
    if (this.phrases.length > 0) {
      this.startRotationTimer();
    }
  }

  startRotationTimer() {
    this.intervalId = setInterval(() => {
      this.rotatePhrase();
    }, this.rotationIntervalMs);
  }

  stopRotationTimer() {
    clearInterval(this.intervalId);
  }

  rotatePhrase() {
    const nextIndex = (this.currentIndex + 1) % this.phrases.length;
    this.currentIndex = nextIndex;

    if (this.soundEnabled) {
      // Play transition sound here (e.g., using a simple audio file)
      console.log('Transition sound played');
    }

    localStorage.setItem('currentPhraseIndex', this.currentIndex);
  }
}
