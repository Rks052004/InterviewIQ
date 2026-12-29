import { useAnimations, useFBX, useGLTF } from "@react-three/drei";
import { attachStream, speakWithBrowserVoice, speechKeyOf, streamVisemes, pageActivated, requestClickToPlay } from "../utils/speechStream";
import { chatbotService } from "./chatbotService";
import { useFrame } from "@react-three/fiber";
import React, { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";

// Only include sitting idle and talking animations
const animationFiles = {
  "Sitting Idle": "/animations/Sitting Idle.fbx",
  "Sitting Talking": "/animations/Sitting Talking.fbx",
};

// Preload animations
Object.values(animationFiles).forEach((url) => {
  useFBX.preload(url);
});

// ReadyPlayerMe visemes map
const azureToOculusVisemes = {
  0: "viseme_sil",
  1: "viseme_PP",
  2: "viseme_aa",
  3: "viseme_aa",
  4: "viseme_E",
  5: "viseme_RR",
  6: "viseme_I",
  7: "viseme_U",
  8: "viseme_O",
  9: "viseme_aa",
  10: "viseme_O",
  11: "viseme_I",
  12: "viseme_sil",
  13: "viseme_RR",
  14: "viseme_nn",
  15: "viseme_SS",
  16: "viseme_CH",
  17: "viseme_TH",
  18: "viseme_FF",
  19: "viseme_DD",
  20: "viseme_kk",
  21: "viseme_PP",
};

export function Avatar(props) {
  // Configuration settings - simplified for production
  const { playAudio, headFollow, smoothMorphTarget, morphTargetSmoothing } = {
    playAudio: true,
    headFollow: true,
    smoothMorphTarget: true,
    morphTargetSmoothing: 0.5
  };

  // The voice that replaced a failed one: { token, audio, lipsync } or null.
  const [fallback, setFallback] = useState(null);

  // Audio setup: a finished clip (audioFilePath + visemes), or a stream whose
  // MP3 chunks and lip-sync data arrive while it plays (streaming TTS).
  const media = useMemo(() => {
    const reply = props.response;
    const speechData = reply?.speechData;
    const key = speechKeyOf(speechData, reply);
    const audioPath = speechData?.stream ? "" : speechData?.audioFilePath || "";
    const audio = new Audio(audioPath || undefined);
    if (key) audio.dataset.speechKey = key;
    return {
      token: {}, // marks a fallback as belonging to this reply
      key,
      text: reply?.response || "",
      streamId: speechData?.stream || null,
      audio,
      lipsync: speechData?.stream ? streamVisemes(speechData.stream) : speechData?.visemes || [],
      hasAudio: Boolean(speechData?.stream || audioPath),
    };
  }, [props.response]);

  // The candidate must always hear the question. If the voice fails - the
  // stream breaks or never starts, a clip can't be played, or the server sent
  // no audio at all - switch to a fallback under the same key (so the answer
  // timer waits for it): the server's finished clip if it sent one, else the
  // browser's own voice. Done in an effect (not in useMemo) so React's
  // StrictMode double mount in development can't detach a live stream.
  useEffect(() => {
    const { token, key, text, streamId, audio, hasAudio } = media;
    let switched = false;
    let browserVoice = null;
    const apply = (next) => {
      if (props.audioRef) props.audioRef.current = next.audio; // right away, for the answer timer
      setFallback({ ...next, token });
    };
    const speakInBrowser = () => {
      browserVoice = speakWithBrowserVoice(text, key);
      if (browserVoice) apply({ audio: browserVoice, lipsync: [] });
    };
    const switchToFallback = (reason, clip, info = {}) => {
      if (switched) return;
      switched = true;
      // The audio is all there but the browser won't start it: almost always
      // the autoplay rule (no click on the page yet). Any other voice would be
      // blocked too - ask for a click, which lets this one play.
      if (info.dataArrived && pageActivated() !== true) {
        console.warn(`Interviewer voice problem (${reason}) - asking for a click to play it.`);
        chatbotService.reportSpeechProblem({ reason: `${reason} (autoplay blocked?)`, key, fallback: "click to play" });
        requestClickToPlay(audio, () => {
          switched = false;
          switchToFallback("still could not play after a click", clip);
        });
        return;
      }
      console.warn(`Interviewer voice problem (${reason}) - using ${clip?.audioFilePath ? "the finished clip" : "the browser's voice"} instead.`);
      chatbotService.reportSpeechProblem({ reason, key, fallback: clip?.audioFilePath ? "clip" : "browser" });
      if (clip?.audioFilePath) {
        const clipAudio = new Audio(clip.audioFilePath);
        clipAudio.dataset.speechKey = key;
        clipAudio.addEventListener("error", speakInBrowser, { once: true });
        apply({ audio: clipAudio, lipsync: clip.visemes || [] });
      } else {
        speakInBrowser();
      }
    };

    let detach = () => {};
    const onClipError = () => switchToFallback(`clip could not be played (error ${audio.error?.code || "?"})`, null);
    if (streamId) {
      detach = attachStream(audio, streamId, { onProblem: switchToFallback }).dispose;
    } else if (hasAudio) {
      audio.addEventListener("error", onClipError, { once: true });
    } else if (key) {
      switchToFallback("the server sent no audio", null); // text-to-speech failed on the server
    }
    return () => {
      switched = true;
      detach();
      audio.removeEventListener("error", onClipError);
      if (browserVoice && !browserVoice.ended) browserVoice.pause();
    };
  }, [media]);
  const active = fallback?.token === media.token ? fallback : media;
  const audio = active.audio;

  // Publish the current utterance's Audio element so the mic pipeline can
  // pause it on barge-in (user starts talking while the avatar is speaking).
  useEffect(() => {
    if (props.audioRef) {
      props.audioRef.current = audio;
    }
  }, [audio, props.audioRef]);

  // Lipsync data (for a stream, a live array that grows while it plays)
  const lipsync = active.lipsync;

  // Load the new model
  const { nodes, materials } = useGLTF("/models/men.glb");
  
  // Default animation is Sitting Idle
  const [animation, setAnimation] = useState("Sitting Idle");
  const group = useRef();

  // Load sitting idle and talking animations
  const animations = useMemo(() => {
    let anims = [];
    Object.entries(animationFiles).forEach(([name, path]) => {
      const { animations } = useFBX(path);
      animations[0].name = name;
      anims.push(animations[0]);
    });
    return anims;
  }, []);

  // Setup animations
  const { actions } = useAnimations(animations, group);

  // Tracks whichever Audio element is actually playing right now, so a new
  // response can stop the previous one before starting - otherwise a fast
  // reply (or auto-send firing back-to-back) leaves two utterances playing
  // at once and the audio comes out garbled.
  const playingAudioRef = useRef(null);

  // Handle visemes and lip-sync with avatar morphs
  useFrame(() => {
    let currentAudioTime = audio.currentTime;
    if (audio.paused || audio.ended) {
      setAnimation("Sitting Idle");
      return;
    }

    // Reset all visemes
    if (nodes.Wolf3D_Avatar?.morphTargetDictionary) {
      Object.values(azureToOculusVisemes).forEach((value) => {
        if (nodes.Wolf3D_Avatar.morphTargetDictionary[value] !== undefined) {
          if (!smoothMorphTarget) {
            nodes.Wolf3D_Avatar.morphTargetInfluences[nodes.Wolf3D_Avatar.morphTargetDictionary[value]] = 0;
          } else {
            nodes.Wolf3D_Avatar.morphTargetInfluences[nodes.Wolf3D_Avatar.morphTargetDictionary[value]] = THREE.MathUtils.lerp(
              nodes.Wolf3D_Avatar.morphTargetInfluences[nodes.Wolf3D_Avatar.morphTargetDictionary[value]],
              0,
              morphTargetSmoothing
            );
          }
        }
      });

      // Apply current viseme
      for (let i = 0; i < lipsync.length; i++) {
        let visemeId = lipsync[i].visemeId;
        let visemeOffsetTime = lipsync[i].audioOffset / 1000;
        let nextVisemeOffsetTime = lipsync[i + 1] ? lipsync[i + 1].audioOffset / 1000 : Infinity;

        if (currentAudioTime >= visemeOffsetTime && currentAudioTime < nextVisemeOffsetTime) {
          const visemeName = azureToOculusVisemes[visemeId];
          if (nodes.Wolf3D_Avatar.morphTargetDictionary[visemeName] !== undefined) {
            if (!smoothMorphTarget) {
              nodes.Wolf3D_Avatar.morphTargetInfluences[nodes.Wolf3D_Avatar.morphTargetDictionary[visemeName]] = 1;
            } else {
              nodes.Wolf3D_Avatar.morphTargetInfluences[nodes.Wolf3D_Avatar.morphTargetDictionary[visemeName]] = THREE.MathUtils.lerp(
                nodes.Wolf3D_Avatar.morphTargetInfluences[nodes.Wolf3D_Avatar.morphTargetDictionary[visemeName]],
                1,
                morphTargetSmoothing
              );
            }
          }

          // Blink occasionally
          if (Math.random() < 0.05 && nodes.Wolf3D_Avatar.morphTargetDictionary["blink"] !== undefined) {
            nodes.Wolf3D_Avatar.morphTargetInfluences[nodes.Wolf3D_Avatar.morphTargetDictionary["blink"]] = 1;
          }
          break;
        }
      }
    }
  });

  // Audio playback handling
  useEffect(() => {
    const handleAudioEnd = () => {
      const currentTime = Date.now();
      localStorage.setItem('questionStartTime', currentTime);
      console.log('Audio finished at time:', currentTime);
      // Always return to Sitting Idle when audio ends
      setAnimation("Sitting Idle");
    };

    // Initialize any default visemes if needed
    if (nodes.Wolf3D_Avatar?.morphTargetDictionary?.["viseme_I"] !== undefined) {
      nodes.Wolf3D_Avatar.morphTargetInfluences[nodes.Wolf3D_Avatar.morphTargetDictionary["viseme_I"]] = 0;
    }

    // Stop whatever the previous response was still playing before this
    // one starts, so only one utterance is ever audible at a time.
    if (playingAudioRef.current && playingAudioRef.current !== audio) {
      playingAudioRef.current.pause();
      playingAudioRef.current.currentTime = 0;
    }
    playingAudioRef.current = audio;

    // Only real replies have audio (the placeholder response before the
    // interview starts has none). play() can also be refused by the browser.
    if (playAudio && (active !== media || media.hasAudio)) {
      // The browser blocks sound until the page has been clicked (e.g. right
      // after a reload): then UserInput shows a "click to hear the question"
      // button instead.
      const blocked = () => {
        chatbotService.reportSpeechProblem({ reason: "the browser blocked autoplay", key: audio.dataset.speechKey, fallback: "click to play" });
        requestClickToPlay(audio);
      };
      if (pageActivated() === false) {
        blocked();
      } else {
        Promise.resolve(audio.play()).catch((err) => {
          console.warn("Could not play the interviewer's audio:", err.message);
          if (err.name === "NotAllowedError") blocked();
        });
      }
      // Set to Sitting Talking when audio plays
      setAnimation("Sitting Talking");
      audio.addEventListener('ended', handleAudioEnd);
      
      return () => {
        audio.removeEventListener('ended', handleAudioEnd);
      };
    } else {
      setAnimation("Sitting Idle");
      audio.pause();
    }
  }, [props.response, audio, media, active, playAudio, nodes]);

  // Animation handling
  useEffect(() => {
    const action = actions[animation];
    if (action) {
      action.reset().fadeIn(0.5).play();
      return () => action.fadeOut(0.5);
    } else {
      console.error(`Animation "${animation}" not found.`);
    }
  }, [animation, actions]);

  // Head following
  useFrame((state) => {
    if (headFollow && group.current) {
      const head = group.current.getObjectByName("Head");
      if (head) {
        head.lookAt(state.camera.position);
      }
    }
  });

  return (
    <group {...props} dispose={null} ref={group}>
      <primitive object={nodes.Hips} />
      <skinnedMesh
        name="Wolf3D_Avatar"
        geometry={nodes.Wolf3D_Avatar.geometry}
        material={materials.Wolf3D_Avatar}
        skeleton={nodes.Wolf3D_Avatar.skeleton}
        morphTargetDictionary={nodes.Wolf3D_Avatar.morphTargetDictionary}
        morphTargetInfluences={nodes.Wolf3D_Avatar.morphTargetInfluences}
      />
      <skinnedMesh
        geometry={nodes.Wolf3D_Avatar_Transparent.geometry}
        material={materials.Wolf3D_Avatar_Transparent}
        skeleton={nodes.Wolf3D_Avatar_Transparent.skeleton}
      />
    </group>
  );
}

useGLTF.preload("/models/men.glb");