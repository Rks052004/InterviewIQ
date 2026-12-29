import React, { useEffect, useRef, useState } from 'react';
import * as cocoSsd from '@tensorflow-models/coco-ssd';
import '@tensorflow/tfjs';

const CIRCLE_SIZE = 130;
const CHECK_EVERY_MS = 1000;     // phone checks: at most once a second...
const MAX_BUSY_SHARE = 0.2;      // ...and busy at most ~20% of the time: after a slow check, wait longer
const MAX_WAIT_MS = 60000;
const FRAME_WIDTH = 320;         // checks run on a small copy of the frame (the model uses 300x300 anyway)
const PHONE_CONFIRM_MS = 2000;   // in view this long before it counts
const PHONE_GONE_MS = 3000;      // out of view this long before a new sighting can count
const PHONE_MIN_SCORE = 0.6;     // detector confidence

const PhoneDetectionComponent = ({ onPhoneDetect, onProctorEvent }) => {
  const videoRef = useRef(null);
  const [model, setModel] = useState(null);
  const [borderColor, setBorderColor] = useState('#33cc33');

  // Draggable floating position - starts bottom-right so it never overlaps
  // the sidebar's round buttons/timer text.
  const [pos, setPos] = useState(() => ({
    x: window.innerWidth - CIRCLE_SIZE - 32,
    y: window.innerHeight - CIRCLE_SIZE - 32,
  }));
  const dragState = useRef(null);

  const onDragStart = (clientX, clientY) => {
    dragState.current = {
      startX: clientX,
      startY: clientY,
      originX: pos.x,
      originY: pos.y,
    };
  };

  const onDragMove = (clientX, clientY) => {
    if (!dragState.current) return;
    const { startX, startY, originX, originY } = dragState.current;
    const nextX = originX + (clientX - startX);
    const nextY = originY + (clientY - startY);
    const maxX = window.innerWidth - CIRCLE_SIZE;
    const maxY = window.innerHeight - CIRCLE_SIZE;
    setPos({
      x: Math.min(Math.max(nextX, 0), Math.max(maxX, 0)),
      y: Math.min(Math.max(nextY, 0), Math.max(maxY, 0)),
    });
  };

  const onDragEnd = () => {
    dragState.current = null;
  };

  useEffect(() => {
    const handleMouseMove = (e) => onDragMove(e.clientX, e.clientY);
    const handleMouseUp = () => onDragEnd();
    const handleTouchMove = (e) => {
      if (e.touches[0]) onDragMove(e.touches[0].clientX, e.touches[0].clientY);
    };
    const handleTouchEnd = () => onDragEnd();

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('touchmove', handleTouchMove);
    window.addEventListener('touchend', handleTouchEnd);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
    };
  }, [pos]);

  // Proctoring (phase E): the camera circle checks for a phone once a second
  // (not while the tab is hidden). A phone counts once it's been in view for PHONE_CONFIRM_MS, and
  // once per sighting (it must be gone for PHONE_GONE_MS before it can count
  // again). Problems with the camera or the detector are reported too, so the
  // report never claims a check ran when it couldn't.
  const onEventRef = useRef(onProctorEvent);
  onEventRef.current = onProctorEvent;
  const report = (type, extra = {}) => onEventRef.current?.({ type, ...extra });

  // Load the COCO-SSD model when the component mounts
  useEffect(() => {
    let cancelled = false;
    cocoSsd.load().then(
      (loadedModel) => { if (!cancelled) setModel(loadedModel); },
      (err) => {
        console.error('Phone detector failed to load:', err);
        if (!cancelled) { setBorderColor('#94a3b8'); report('detector_unavailable'); }
      }
    );
    return () => { cancelled = true; };
  }, []);

  // Set up the webcam feed
  useEffect(() => {
    let stream = null;
    let cancelled = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      report('camera_unavailable');
      return undefined;
    }
    navigator.mediaDevices.getUserMedia({ video: true }).then(
      (s) => {
        if (cancelled) { s.getTracks().forEach((t) => t.stop()); return; }
        stream = s;
        videoRef.current.srcObject = stream;
        // play() is interrupted if the stream is replaced (e.g. React StrictMode).
        videoRef.current.play().catch(() => {});
        // The camera was unplugged or turned off during the interview.
        stream.getVideoTracks().forEach((track) => track.addEventListener('ended', () => {
          setBorderColor('#94a3b8');
          report('camera_unavailable');
        }));
      },
      (err) => {
        console.error('Camera not available:', err);
        setBorderColor('#94a3b8');
        report('camera_unavailable');
      }
    );
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // Look for a phone once a second. A failed check is skipped, never fatal:
  // the loop keeps going.
  useEffect(() => {
    if (!model) return undefined;
    let cancelled = false;
    let timer = null;
    let seenSince = null;   // phone continuously in view since (ms)
    let lastSeen = 0;       // last time a phone was in view (ms)
    let counted = false;    // this sighting was already reported
    let failures = 0;
    const frame = document.createElement('canvas');
    const check = async () => {
      if (cancelled) return;
      const video = videoRef.current;
      const started = Date.now();
      try {
        if (video && video.readyState >= 2 && video.videoWidth > 0 && !document.hidden) {
          frame.width = FRAME_WIDTH;
          frame.height = Math.round((FRAME_WIDTH * video.videoHeight) / video.videoWidth) || 240;
          frame.getContext('2d')?.drawImage(video, 0, 0, frame.width, frame.height);
          const predictions = await model.detect(frame);
          const phone = predictions.some((p) => p.class === 'cell phone' && p.score >= PHONE_MIN_SCORE);
          const now = Date.now();
          if (phone) {
            lastSeen = now;
            if (seenSince === null) seenSince = now;
            if (!counted && now - seenSince >= PHONE_CONFIRM_MS) {
              counted = true;
              report('phone_detected');
            }
          } else if (seenSince !== null && now - lastSeen >= PHONE_GONE_MS) {
            seenSince = null;
            counted = false;
          }
          onPhoneDetect?.(phone);
          setBorderColor(phone ? '#ff4444' : '#33cc33');
          failures = 0;
        }
      } catch (err) {
        failures += 1;
        if (failures === 1 || failures % 50 === 0) console.error(`Phone check failed (${failures}x):`, err);
      }
      // A slow computer checks less often instead of slowing the interview down.
      const took = Date.now() - started;
      const wait = Math.min(MAX_WAIT_MS, Math.max(CHECK_EVERY_MS, took / MAX_BUSY_SHARE - took));
      if (!cancelled) timer = setTimeout(check, wait);
    };
    check();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [model]);

  const webcamStyle = {
    position: 'fixed',
    top: pos.y,
    left: pos.x,
    width: `${CIRCLE_SIZE}px`,
    height: `${CIRCLE_SIZE}px`,
    borderRadius: '50%',
    border: `3px solid ${borderColor}`,
    overflow: 'hidden',
    cursor: 'grab',
    zIndex: 1000,
    boxShadow: '0 6px 20px rgba(15, 23, 42, 0.25)',
    touchAction: 'none',
  };

  return (
    <div
      style={webcamStyle}
      onMouseDown={(e) => onDragStart(e.clientX, e.clientY)}
      onTouchStart={(e) => {
        if (e.touches[0]) onDragStart(e.touches[0].clientX, e.touches[0].clientY);
      }}
      title="Drag to move"
    >
      <video
        ref={videoRef}
        style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover', pointerEvents: 'none' }}
      />
    </div>
  );
};

export default PhoneDetectionComponent;
