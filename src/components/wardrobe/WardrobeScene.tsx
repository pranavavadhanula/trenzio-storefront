import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import {
  ContactShadows,
  Environment,
  Lightformer,
  Line,
  OrbitControls,
  RoundedBox,
  Sparkles,
} from '@react-three/drei';
import type { Product } from '../../types';

const BRASS = '#b19a76';
const CREAM = '#efe7da';
const CREAM_LIGHT = '#f7f2e9';
const CREAM_DARK = '#e2d8c8';
const INTERIOR = '#e9dfd0';
const FLOOR = '#e6ddcf';
const WALL = '#f1ebe1';

const FALLBACK_COLORS = [
  '#c8b7a1',
  '#8f8374',
  '#d9cdbb',
  '#a6a99b',
  '#6f6a62',
  '#e7ddd0',
  '#b9a58d',
  '#9aa3a6',
];

// The physical wardrobe is procedural, so its dimensions are known and can be
// validated against the real geometry with a bounding-box measurement.
// Doors pivot at ±1.68 and swing 1.75 rad, which takes them noticeably wider and
// much further forward than the closed shell — the camera fit must allow for
// that so nothing is clipped once the doors open.
const DOOR_PIVOT_X = 1.68;
const DOOR_WIDTH = 1.58;
const DOOR_HEIGHT = 3.02;
const DOOR_CENTER_Y = 1.69;
const DOOR_CENTER_OFFSET = 0.8;
const DOOR_OPEN_ANGLE = 1.75;
const OPEN_DOOR_HALF_WIDTH =
  DOOR_PIVOT_X +
  Math.abs(Math.cos(DOOR_OPEN_ANGLE)) * (DOOR_CENTER_OFFSET + DOOR_WIDTH / 2 + 0.03) +
  0.06;
const OPEN_DOOR_NEAR_Z =
  0.75 +
  Math.abs(Math.sin(DOOR_OPEN_ANGLE)) * (DOOR_CENTER_OFFSET + DOOR_WIDTH / 2 + 0.03) +
  0.04;
const OPEN_DOOR_TOP_Y = DOOR_CENTER_Y + DOOR_HEIGHT / 2;
const OPEN_DOOR_BOTTOM_Y = DOOR_CENTER_Y - DOOR_HEIGHT / 2;

// Each entry is a slab of the wardrobe at a given depth. Fitting every slab,
// including the doors at their open position, keeps the whole object inside the
// safe area in both the closed and open states.
type FitPlane = {
  z: number;
  topY: number;
  bottomY: number;
  halfWidth: number;
};

type WardrobeBounds = {
  centerX: number;
  centerZ: number;
  centerY: number;
  planes: FitPlane[];
};

const FALLBACK_BOUNDS: WardrobeBounds = {
  centerX: 0,
  centerZ: 0,
  centerY: DOOR_CENTER_Y,
  planes: [
    { z: 0.86, topY: 3.32, bottomY: 0, halfWidth: 1.81 },
    {
      z: OPEN_DOOR_NEAR_Z,
      topY: OPEN_DOOR_TOP_Y,
      bottomY: OPEN_DOOR_BOTTOM_Y,
      halfWidth: OPEN_DOOR_HALF_WIDTH,
    },
  ],
};

function safeColor(product: Product, index: number) {
  const raw = product.colors?.find((color) => color.hex)?.hex;
  if (raw && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw.trim())) {
    return raw.trim();
  }
  return FALLBACK_COLORS[index % FALLBACK_COLORS.length];
}

function extrudeShape(shape: THREE.Shape) {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.045,
    steps: 1,
    curveSegments: 8,
    bevelEnabled: true,
    bevelThickness: 0.012,
    bevelSize: 0.012,
    bevelSegments: 2,
  });
  geometry.center();
  geometry.computeVertexNormals();
  return geometry;
}

const TOP_GEOMETRY = (() => {
  const shape = new THREE.Shape();
  shape.moveTo(-0.09, 0.37);
  shape.lineTo(-0.2, 0.36);
  shape.lineTo(-0.32, 0.12);
  shape.quadraticCurveTo(-0.34, 0.07, -0.29, 0.03);
  shape.lineTo(-0.24, 0.07);
  shape.lineTo(-0.2, 0.16);
  shape.lineTo(-0.2, -0.42);
  shape.quadraticCurveTo(-0.2, -0.45, -0.17, -0.45);
  shape.lineTo(0.17, -0.45);
  shape.quadraticCurveTo(0.2, -0.45, 0.2, -0.42);
  shape.lineTo(0.2, 0.16);
  shape.lineTo(0.24, 0.07);
  shape.lineTo(0.29, 0.03);
  shape.quadraticCurveTo(0.34, 0.07, 0.32, 0.12);
  shape.lineTo(0.2, 0.36);
  shape.lineTo(0.09, 0.37);
  shape.quadraticCurveTo(0, 0.29, -0.09, 0.37);
  return extrudeShape(shape);
})();

const DRESS_GEOMETRY = (() => {
  const shape = new THREE.Shape();
  shape.moveTo(-0.09, 0.37);
  shape.lineTo(-0.19, 0.36);
  shape.lineTo(-0.3, 0.14);
  shape.lineTo(-0.22, 0.06);
  shape.lineTo(-0.2, 0.16);
  shape.lineTo(-0.25, -0.47);
  shape.quadraticCurveTo(0, -0.5, 0.25, -0.47);
  shape.lineTo(0.2, 0.16);
  shape.lineTo(0.22, 0.06);
  shape.lineTo(0.3, 0.14);
  shape.lineTo(0.19, 0.36);
  shape.lineTo(0.09, 0.37);
  shape.quadraticCurveTo(0, 0.29, -0.09, 0.37);
  return extrudeShape(shape);
})();

const PANTS_GEOMETRY = (() => {
  const shape = new THREE.Shape();
  shape.moveTo(-0.17, 0.4);
  shape.lineTo(0.17, 0.4);
  shape.lineTo(0.2, -0.02);
  shape.lineTo(0.16, -0.46);
  shape.lineTo(0.03, -0.46);
  shape.lineTo(0.005, -0.04);
  shape.lineTo(-0.005, -0.04);
  shape.lineTo(-0.03, -0.46);
  shape.lineTo(-0.16, -0.46);
  shape.lineTo(-0.2, -0.02);
  shape.closePath();
  return extrudeShape(shape);
})();

function geometryFor(product: Product) {
  if (product.category === 'Pants') return PANTS_GEOMETRY;
  if (product.category === 'Traditional' || product.gender === 'Women') {
    return product.name.toLowerCase().includes('dress') ||
      product.name.toLowerCase().includes('gown') ||
      product.category === 'Traditional'
      ? DRESS_GEOMETRY
      : TOP_GEOMETRY;
  }
  return TOP_GEOMETRY;
}

function Hanger() {
  const railY = 2.1;
  return (
    <group>
      {/* Hook looped over the brass rail */}
      <mesh position={[0, railY + 0.045, 0]} rotation={[0, Math.PI / 2, 0]}>
        <torusGeometry args={[0.045, 0.006, 6, 18, Math.PI * 1.35]} />
        <meshStandardMaterial color={BRASS} metalness={0.9} roughness={0.28} />
      </mesh>
      <mesh position={[0, railY - 0.04, 0]}>
        <cylinderGeometry args={[0.006, 0.006, 0.12, 6]} />
        <meshStandardMaterial color={BRASS} metalness={0.9} roughness={0.28} />
      </mesh>
      {/* Slim wooden hanger */}
      <Line
        points={[
          [-0.2, railY - 0.16, 0],
          [0, railY - 0.1, 0],
          [0.2, railY - 0.16, 0],
        ]}
        color="#c4ad88"
        lineWidth={1.6}
      />
      <Line
        points={[
          [-0.2, railY - 0.16, 0],
          [0.2, railY - 0.16, 0],
        ]}
        color="#c4ad88"
        lineWidth={1.6}
      />
    </group>
  );
}

type ItemProps = {
  product: Product;
  index: number;
  selected: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  setCursor: (cursor: string) => void;
};

function HangingGarment({
  product,
  index,
  position,
  selected,
  onSelect,
  onHover,
  setCursor,
}: ItemProps & { position: [number, number, number] }) {
  const group = useRef<THREE.Group>(null);
  const [hovered, setHovered] = useState(false);
  const color = safeColor(product, index);
  const geometry = geometryFor(product);

  useFrame((_, delta) => {
    if (!group.current) return;
    const target = hovered || selected ? 1.05 : 1;
    group.current.scale.x = THREE.MathUtils.damp(group.current.scale.x, target, 8, delta);
    group.current.scale.y = THREE.MathUtils.damp(group.current.scale.y, target, 8, delta);
    group.current.scale.z = THREE.MathUtils.damp(group.current.scale.z, target, 8, delta);
  });

  const activate = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    if (event.delta > 7) return;
    onSelect(product.id);
  };

  return (
    <group position={position}>
      <Hanger />
      <group ref={group} position={[0, 1.52, 0]}>
        <mesh
          geometry={geometry}
          castShadow
          onClick={activate}
          onPointerOver={(event) => {
            event.stopPropagation();
            setHovered(true);
            setCursor('pointer');
            onHover(product.id);
          }}
          onPointerOut={() => {
            setHovered(false);
            setCursor('');
            onHover(null);
          }}
        >
          <meshStandardMaterial
            color={color}
            roughness={0.86}
            metalness={0.02}
            side={THREE.DoubleSide}
            emissive={selected ? '#b19a76' : hovered ? '#8a7458' : '#000000'}
            emissiveIntensity={selected ? 0.28 : hovered ? 0.16 : 0}
          />
        </mesh>
      </group>
    </group>
  );
}

function FoldedGarment({
  product,
  index,
  position,
  selected,
  onSelect,
  onHover,
  setCursor,
}: ItemProps & { position: [number, number, number] }) {
  const color = safeColor(product, index);
  const [hovered, setHovered] = useState(false);
  const group = useRef<THREE.Group>(null);

  useFrame((_, delta) => {
    if (!group.current) return;
    const target = hovered || selected ? 1.06 : 1;
    group.current.scale.x = THREE.MathUtils.damp(group.current.scale.x, target, 8, delta);
    group.current.scale.y = THREE.MathUtils.damp(group.current.scale.y, target, 8, delta);
    group.current.scale.z = THREE.MathUtils.damp(group.current.scale.z, target, 8, delta);
  });

  const activate = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    if (event.delta > 7) return;
    onSelect(product.id);
  };

  return (
    <group ref={group} position={position}>
      {[0, 1, 2].map((layer) => (
        <RoundedBox
          key={layer}
          args={[0.36, 0.055, 0.3]}
          radius={0.014}
          smoothness={3}
          position={[layer === 1 ? 0.012 : 0, 0.035 + layer * 0.052, layer === 2 ? 0.008 : 0]}
          rotation={[0, layer === 1 ? 0.04 : layer === 2 ? -0.03 : 0, 0]}
          castShadow
        >
          <meshStandardMaterial
            color={color}
            roughness={0.9}
            metalness={0.02}
            emissive={selected ? '#b19a76' : '#000000'}
            emissiveIntensity={selected ? 0.24 : 0}
          />
        </RoundedBox>
      ))}
      <mesh
        position={[0, 0.1, 0]}
        onClick={activate}
        onPointerOver={(event) => {
          event.stopPropagation();
          setHovered(true);
          setCursor('pointer');
          onHover(product.id);
        }}
        onPointerOut={() => {
          setHovered(false);
          setCursor('');
          onHover(null);
        }}
      >
        <boxGeometry args={[0.42, 0.26, 0.36]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
    </group>
  );
}

function Door({
  side,
  open,
  onToggle,
  setCursor,
}: {
  side: -1 | 1;
  open: boolean;
  onToggle: () => void;
  setCursor: (cursor: string) => void;
}) {
  const pivot = useRef<THREE.Group>(null);
  const progress = useRef(0);
  const [hovered, setHovered] = useState(false);

  useFrame((_, delta) => {
    const target = open ? 1 : 0;
    progress.current = THREE.MathUtils.damp(
      progress.current,
      target,
      4.2,
      Math.min(delta, 0.06)
    );
    if (pivot.current) {
      pivot.current.rotation.y = side * progress.current * 1.75;
    }
  });

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    if (event.delta > 7) return;
    onToggle();
  };

  return (
    <group ref={pivot} position={[side * 1.68, 0, 0.75]}>
      <RoundedBox
        args={[DOOR_WIDTH, DOOR_HEIGHT, 0.07]}
        radius={0.018}
        smoothness={3}
        position={[side * -DOOR_CENTER_OFFSET, DOOR_CENTER_Y, 0]}
        castShadow
        onClick={handleClick}
        onPointerOver={(event) => {
          event.stopPropagation();
          setHovered(true);
          setCursor('pointer');
        }}
        onPointerOut={() => {
          setHovered(false);
          setCursor('');
        }}
      >
        <meshStandardMaterial
          color={hovered ? '#f3ecdf' : CREAM}
          roughness={0.52}
          metalness={0.04}
        />
      </RoundedBox>

      {/* Recessed panel and inner trim */}
      <RoundedBox
        args={[1.3, 2.52, 0.035]}
        radius={0.012}
        smoothness={3}
        position={[side * -0.8, 1.72, 0.045]}
      >
        <meshStandardMaterial color={CREAM_LIGHT} roughness={0.58} metalness={0.03} />
      </RoundedBox>
      <RoundedBox
        args={[1.14, 2.34, 0.02]}
        radius={0.008}
        smoothness={2}
        position={[side * -0.8, 1.72, 0.062]}
      >
        <meshStandardMaterial color={CREAM_DARK} roughness={0.66} metalness={0.02} />
      </RoundedBox>

      {/* Brass pull */}
      <mesh position={[side * -1.52, 1.62, 0.11]}>
        <cylinderGeometry args={[0.016, 0.016, 0.5, 10]} />
        <meshStandardMaterial color={BRASS} metalness={0.92} roughness={0.24} />
      </mesh>
      {[1.36, 1.88].map((y) => (
        <mesh key={y} position={[side * -1.52, y, 0.075]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.011, 0.011, 0.07, 8]} />
          <meshStandardMaterial color={BRASS} metalness={0.92} roughness={0.24} />
        </mesh>
      ))}
    </group>
  );
}

function WardrobeFrame() {
  return (
    <group>
      {/* Plinth and cornice */}
      <RoundedBox args={[3.58, 0.16, 1.66]} radius={0.03} smoothness={3} position={[0, 0.08, 0]} castShadow>
        <meshStandardMaterial color={CREAM_DARK} roughness={0.62} metalness={0.03} />
      </RoundedBox>
      <RoundedBox args={[3.62, 0.12, 1.7]} radius={0.028} smoothness={3} position={[0, 3.26, 0]} castShadow>
        <meshStandardMaterial color={CREAM} roughness={0.5} metalness={0.04} />
      </RoundedBox>

      {/* Carcass */}
      {[-1.68, 1.68].map((x) => (
        <RoundedBox
          key={x}
          args={[0.1, 3.12, 1.54]}
          radius={0.02}
          smoothness={3}
          position={[x, 1.7, 0]}
          castShadow
        >
          <meshStandardMaterial color={CREAM} roughness={0.56} metalness={0.03} />
        </RoundedBox>
      ))}
      <RoundedBox args={[3.26, 3.12, 0.08]} radius={0.015} smoothness={2} position={[0, 1.7, -0.73]}>
        <meshStandardMaterial color={INTERIOR} roughness={0.88} metalness={0.01} />
      </RoundedBox>
      <RoundedBox args={[3.24, 0.06, 1.46]} radius={0.012} smoothness={2} position={[0, 0.19, 0]}>
        <meshStandardMaterial color={CREAM_DARK} roughness={0.78} />
      </RoundedBox>
      <RoundedBox args={[3.24, 0.05, 1.42]} radius={0.01} smoothness={2} position={[0, 3.16, 0]}>
        <meshStandardMaterial color={CREAM_LIGHT} roughness={0.7} />
      </RoundedBox>

      {/* Fluted back panel */}
      {[-1.02, -0.34, 0.34, 1.02].map((x, index) => (
        <mesh key={x} position={[x, 1.72, -0.675]}>
          <boxGeometry args={[0.5, 2.7, 0.018]} />
          <meshStandardMaterial color={index % 2 === 0 ? '#e6dbc9' : '#e9dfd0'} roughness={0.92} />
        </mesh>
      ))}

      {/* Hanging rail */}
      <mesh position={[0, 2.1, -0.27]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.017, 0.017, 2.72, 12]} />
        <meshStandardMaterial color={BRASS} metalness={0.94} roughness={0.22} />
      </mesh>
      {[-1.4, 1.4].map((x) => (
        <mesh key={x} position={[x, 2.1, -0.27]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.014, 0.014, 0.16, 8]} />
          <meshStandardMaterial color={BRASS} metalness={0.94} roughness={0.22} />
        </mesh>
      ))}

      {/* Lower shelf */}
      <RoundedBox args={[3.02, 0.05, 0.92]} radius={0.01} smoothness={2} position={[0, 0.68, 0.17]} castShadow>
        <meshStandardMaterial color={CREAM_LIGHT} roughness={0.62} metalness={0.03} />
      </RoundedBox>
      <mesh position={[0, 0.655, 0.63]}>
        <boxGeometry args={[3.02, 0.07, 0.02]} />
        <meshStandardMaterial color={BRASS} metalness={0.8} roughness={0.35} />
      </mesh>

      {/* Lower drawer fronts */}
      {[-0.77, 0.77].map((x) => (
        <group key={`drawer-${x}`}>
          <RoundedBox
            args={[1.42, 0.4, 0.05]}
            radius={0.01}
            smoothness={2}
            position={[x, 0.42, 0.6]}
            castShadow
          >
            <meshStandardMaterial color={CREAM_LIGHT} roughness={0.58} metalness={0.03} />
          </RoundedBox>
          <mesh position={[x, 0.42, 0.635]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.011, 0.011, 0.24, 8]} />
            <meshStandardMaterial color={BRASS} metalness={0.92} roughness={0.24} />
          </mesh>
        </group>
      ))}

      {/* Soft interior lighting bars */}
      {[-1.1, 1.1].map((x) => (
        <mesh key={x} position={[x, 3.12, 0.1]}>
          <boxGeometry args={[0.8, 0.018, 0.05]} />
          <meshStandardMaterial color="#fff3dd" emissive="#ffdfae" emissiveIntensity={2.4} />
        </mesh>
      ))}
    </group>
  );
}

/**
 * Wraps the shell and doors, measures the real bounding box once mounted, and
 * reports it upward so the camera fit uses actual geometry rather than guesses.
 */
function WardrobeShell({
  open,
  onToggleOpen,
  setCursor,
  onMeasured,
}: {
  open: boolean;
  onToggleOpen: () => void;
  setCursor: (cursor: string) => void;
  onMeasured: (bounds: WardrobeBounds) => void;
}) {
  const shell = useRef<THREE.Group>(null);

  useEffect(() => {
    const node = shell.current;
    if (!node) return;

    const box = new THREE.Box3().setFromObject(node);
    if (box.isEmpty()) return;

    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    if (!Number.isFinite(size.x) || size.x <= 0 || size.y <= 0) return;

    // The measured box already includes the closed doors, so its half-width is
    // the true shell width. (The open-door envelope is added separately below.)
    const frameHalfWidth = Math.max(size.x / 2, 0.1);

    onMeasured({
      centerX: center.x,
      centerZ: 0,
      centerY: center.y,
      planes: [
        // Closed shell: the front of the frame is the nearest surface.
        {
          z: 0.86,
          topY: box.max.y,
          bottomY: box.min.y,
          halfWidth: frameHalfWidth,
        },
        // Doors fully open: they swing forward, so they are fitted at the near
        // plane at which they would otherwise overlap the edges of the canvas.
        {
          z: OPEN_DOOR_NEAR_Z,
          topY: OPEN_DOOR_TOP_Y,
          bottomY: OPEN_DOOR_BOTTOM_Y,
          halfWidth: OPEN_DOOR_HALF_WIDTH,
        },
      ],
    });
  }, [onMeasured]);

  return (
    <group ref={shell}>
      <WardrobeFrame />
      <Door side={-1} open={open} onToggle={onToggleOpen} setCursor={setCursor} />
      <Door side={1} open={open} onToggle={onToggleOpen} setCursor={setCursor} />
    </group>
  );
}

type OrbitLike = {
  target: THREE.Vector3;
  minDistance: number;
  maxDistance: number;
  update: () => void;
};

type CameraRigProps = {
  bounds: WardrobeBounds;
  topInset: number;
  bottomInset: number;
};

/**
 * Frames the whole wardrobe from its measured bounds instead of hardcoded
 * positions. Each slab of the model (closed shell and the swing-out doors) is
 * tested at its own depth, so the fit is valid at every aspect ratio and with
 * the doors either shut or open. The look-at point is shifted to the centre of
 * the area not covered by the header and the caption.
 */
function CameraRig({ bounds, topInset, bottomInset }: CameraRigProps) {
  const { camera, size, scene } = useThree();
  const controls = useThree((state) => state.controls) as unknown as OrbitLike | null;

  useEffect(() => {
    const perspective = camera as THREE.PerspectiveCamera;
    const height = Math.max(size.height, 1);
    const width = Math.max(size.width, 1);
    const aspect = width / height;

    const vFov = THREE.MathUtils.degToRad(perspective.fov);
    const tanV = Math.tan(vFov / 2);

    const safeTop = THREE.MathUtils.clamp(topInset, 0, height * 0.6);
    const safeBottom = THREE.MathUtils.clamp(bottomInset, 0, height * 0.35);

    // Allowed region in normalised device coordinates. The wardrobe is kept
    // clear of the header at the top and the caption at the bottom, with a
    // small breathing margin on every edge.
    const pad = 0.05;
    const ndcX = 1 - pad;
    const ndcTop = 1 - (2 * safeTop) / height - pad;
    const ndcBottom = -1 + (2 * safeBottom) / height + pad;
    const ndcCenterY = (ndcTop + ndcBottom) / 2;

    // Corner points of every slab of the model in world space.
    const corners: THREE.Vector3[] = [];
    for (const plane of bounds.planes) {
      for (const sx of [-1, 1]) {
        for (const y of [plane.topY, plane.bottomY]) {
          corners.push(
            new THREE.Vector3(bounds.centerX + sx * plane.halfWidth, y, plane.z)
          );
        }
      }
    }

    const target = new THREE.Vector3(bounds.centerX, bounds.centerY, bounds.centerZ);
    const probe = new THREE.PerspectiveCamera(perspective.fov, aspect, 0.01, 1000);
    const tilt = 0.055;

    const project = (distance: number) => {
      probe.position.set(
        target.x,
        target.y + Math.sin(tilt) * distance,
        target.z + Math.cos(tilt) * distance
      );
      probe.lookAt(target);
      probe.updateMatrixWorld(true);
      probe.updateProjectionMatrix();

      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const corner of corners) {
        const ndc = corner.clone().project(probe);
        minX = Math.min(minX, ndc.x);
        maxX = Math.max(maxX, ndc.x);
        minY = Math.min(minY, ndc.y);
        maxY = Math.max(maxY, ndc.y);
      }
      const fits =
        minX >= -ndcX &&
        maxX <= ndcX &&
        minY >= ndcBottom &&
        maxY <= ndcTop;
      return { fits, minX, maxX, minY, maxY };
    };

    // Smallest camera distance at which every corner sits inside the allowed
    // region. Binary search is exact for this monotonic relationship.
    const fitDistance = () => {
      let lo = 3;
      let hi = 60;
      if (!project(hi).fits) return hi;
      for (let i = 0; i < 28; i += 1) {
        const mid = (lo + hi) / 2;
        if (project(mid).fits) hi = mid;
        else lo = mid;
      }
      return hi;
    };

    // Aim at the vertical centre of the cleared area, then re-fit. A few passes
    // are enough because the offset changes the required distance only slightly.
    let distance = 8;
    for (let pass = 0; pass < 4; pass += 1) {
      distance = fitDistance();
      const { minY, maxY } = project(distance);
      const error = (minY + maxY) / 2 - ndcCenterY;
      target.y += error * distance * tanV;
    }
    distance = fitDistance();

    perspective.position.set(
      target.x,
      target.y + Math.sin(tilt) * distance,
      target.z + Math.cos(tilt) * distance
    );
    perspective.near = Math.max(0.05, distance * 0.02);
    perspective.far = Math.max(60, distance * 5);
    perspective.updateProjectionMatrix();
    perspective.lookAt(target);

    // Keep the gallery haze tied to the camera distance so the wardrobe is
    // never fogged, while the far edge of the floor still dissolves into the
    // background at any aspect ratio.
    const fog = scene.fog;
    if (fog && 'near' in fog && 'far' in fog) {
      fog.near = distance * 1.5;
      fog.far = distance * 4;
    }

    if (controls) {
      controls.target.copy(target);
      controls.minDistance = Math.max(2.5, distance * 0.55);
      controls.maxDistance = distance * 1.8;
      controls.update();
    }
  }, [camera, controls, scene, size.width, size.height, topInset, bottomInset, bounds]);

  return null;
}

type SceneProps = {
  products: Product[];
  active: boolean;
  open: boolean;
  onToggleOpen: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  reducedMotion: boolean;
  onReady: () => void;
  topInset: number;
  bottomInset: number;
};

export function WardrobeScene({
  products,
  active,
  open,
  onToggleOpen,
  selectedId,
  onSelect,
  onHover,
  reducedMotion,
  onReady,
  topInset,
  bottomInset,
}: SceneProps) {
  useEffect(() => {
    const previous = document.body.style.cursor;
    return () => {
      document.body.style.cursor = previous;
    };
  }, []);

  const setCursor = (cursor: string) => {
    document.body.style.cursor = cursor;
  };

  const [bounds, setBounds] = useState<WardrobeBounds>(FALLBACK_BOUNDS);
  const handleMeasured = useCallback((next: WardrobeBounds) => setBounds(next), []);

  const hanging = useMemo(() => products.slice(0, 4), [products]);
  const folded = useMemo(() => products.slice(4, 8), [products]);

  const hangingPositions = useMemo<[number, number, number][]>(
    () =>
      hanging.map((_, index) => [
        (index - (hanging.length - 1) / 2) * 0.66,
        0,
        -0.27,
      ]),
    [hanging]
  );

  const foldedPositions = useMemo<[number, number, number][]>(
    () =>
      folded.map((_, index) => [
        (index - (folded.length - 1) / 2) * 0.42,
        0.71,
        0.18,
      ]),
    [folded]
  );

  return (
    <Canvas
      dpr={[1, 1.75]}
      frameloop={active ? 'always' : 'never'}
      gl={{ antialias: true, powerPreference: 'high-performance' }}
      camera={{ position: [0, 2.0, 8], fov: 40, near: 0.1, far: 80 }}
      onCreated={onReady}
    >
      <color attach="background" args={[WALL]} />
      <fog attach="fog" args={[WALL, 15, 40]} />
      <CameraRig bounds={bounds} topInset={topInset} bottomInset={bottomInset} />

      <ambientLight intensity={0.85} color="#fff6ea" />
      <directionalLight position={[4.5, 6, 5]} intensity={1.55} color="#fff1dc" />
      <directionalLight position={[-5, 3.5, 2.5]} intensity={0.55} color="#e9eeff" />
      <pointLight position={[0, 2.7, 0.35]} intensity={5.5} distance={4.6} color="#ffdfb0" />
      <pointLight position={[-1.35, 2.55, 0.25]} intensity={1.6} distance={3} color="#fff0cf" />
      <pointLight position={[1.35, 2.55, 0.25]} intensity={1.6} distance={3} color="#fff0cf" />

      <Environment resolution={96} frames={1}>
        <Lightformer intensity={2.4} position={[0, 4.5, 3.5]} scale={[7, 4, 1]} color="#fff5e6" />
        <Lightformer intensity={1.3} position={[-4, 2.2, 2]} scale={[2, 4, 1]} color="#ffe9d0" />
        <Lightformer intensity={1.1} position={[4, 2.4, 1.5]} scale={[2, 4, 1]} color="#eef1ff" />
        <Lightformer intensity={0.9} position={[0, 1.4, -4]} scale={[8, 3, 1]} color="#f3e8d8" />
      </Environment>

      <group position={[0, 0, 0]}>
        <WardrobeShell
          open={open}
          onToggleOpen={onToggleOpen}
          setCursor={setCursor}
          onMeasured={handleMeasured}
        />
        {hanging.map((product, index) => (
          <HangingGarment
            key={product.id}
            product={product}
            index={index}
            position={hangingPositions[index]}
            selected={selectedId === product.id}
            onSelect={onSelect}
            onHover={onHover}
            setCursor={setCursor}
          />
        ))}
        {folded.map((product, index) => (
          <FoldedGarment
            key={product.id}
            product={product}
            index={index + 4}
            position={foldedPositions[index]}
            selected={selectedId === product.id}
            onSelect={onSelect}
            onHover={onHover}
            setCursor={setCursor}
          />
        ))}
      </group>

      {!reducedMotion && (
        <Sparkles
          count={26}
          scale={[2.7, 2.4, 1]}
          position={[0, 1.75, 0.05]}
          size={1.4}
          speed={0.18}
          opacity={0.28}
          color="#fff1d6"
        />
      )}

      {/* Gallery floor and rug */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]} receiveShadow>
        <planeGeometry args={[120, 120]} />
        <meshStandardMaterial color={FLOOR} roughness={0.96} metalness={0} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.006, 1.15]}>
        <circleGeometry args={[2.75, 64]} />
        <meshStandardMaterial color="#ddd2c2" roughness={1} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 1.15]}>
        <ringGeometry args={[2.58, 2.62, 64]} />
        <meshStandardMaterial color="#c9b99f" roughness={0.9} />
      </mesh>

      <ContactShadows
        position={[0, 0.012, 0.2]}
        opacity={0.42}
        scale={9}
        blur={2.8}
        far={4}
        frames={1}
        color="#6d5f4d"
      />

      <OrbitControls
        makeDefault
        enablePan={false}
        enableDamping
        dampingFactor={0.075}
        rotateSpeed={0.7}
        zoomSpeed={0.65}
        minDistance={2.5}
        maxDistance={20}
        minPolarAngle={Math.PI * 0.24}
        maxPolarAngle={Math.PI * 0.55}
      />
    </Canvas>
  );
}

export default WardrobeScene;
