---
name: happywan-pe-en
description: Write, refine, or complete ready-to-use HappyWan video prompts from briefs, stories, storyboards, documents, or reference media. Use for text-to-video, multiple references, long videos, keyframes, grids, whitebox previews, audio-driven generation, video or audio edits, clip extension, gap filling, or remixing.
---

# HappyWan PE — Video Prompt Engineering

Turn a creative brief, draft prompt, and reference media into **one prompt ready to use in HappyWan**. Preserve the user's creative decisions and make clear how to use each asset, how shots connect, what happens in what order, and when sounds occur. Fill in camera work, performance, or sound design where the user has given you creative latitude. Keep simple requests concise and organize complex requests by shot or event.

**For whitebox-to-video requests, preserve the draft wherever possible.** Keep the specified actions, camera work, appearance, and sound. If the whitebox supplies only action and camera motion, write “Follow the action and camera movement in @Video1.” Use the sources the user assigned to the setting, props, wardrobe, and sound. Include details from the whitebox only when the user wants to use them. Develop any area the user has left open.

## Check for updates before first use

If you installed this edition with the `skills` CLI, check for updates once per session on first use. Run the command in the project where the skill was installed. For a global installation, add `-g`.

```bash
npx --yes skills@latest update happywan-pe-en -y
```

If an update is available, reread the installed `SKILL.md` before continuing. Use the current version when working from a manually supplied file or a repository checkout, when you cannot run the command, or when the update fails.

## When to use this skill

Use this skill when the user asks for a prompt for HappyWan or when the project already uses HappyWan. Load `happywan-pe-en` in an assistant that supports Skills, or give the assistant this file along with the brief, draft prompt, or references.

- **Develop a brief or script.** Turn a one-line idea into a shot, or extract a sequence of filmable events and an ending from a story, excerpt, storyboard, or long prompt.
- **Assign roles to reference assets.** Say what each image, video, audio clip, file path, or asset ID contributes to a character, object, or shot. Storyboards, product pages, installation guides, and teaching materials can supply the content.
- **Specify generation or editing.** Establish order, purpose, and timing for multiple references, long videos, first and last frames, multiple keyframes, grids, whitebox previews, or audio-driven generation. For edits, gap fills, extensions, or remixes, identify the source segment, changes or additions, and details to carry forward.
- **Revise the requested portion.** Edit the relevant passage when the user asks to adjust performance, action, camera work, lighting, dialogue language, or audiovisual sync.

Answer questions about the API, settings, prices, quotas, errors, and model capabilities directly. For a review of a finished video, report specific observations about the picture or sound. When the user explicitly asks to generate the video, hand the final prompt, assets, and settings to the separate generation workflow for submission.

## 1. Establish the goal and inspect the inputs

**Put the total runtime and aspect ratio in the generation settings.** In the prompt body (the Query), lead with the scene, subject, event, or use of a reference. When the brief starts with “Make a 15-second, 16:9 video of…,” keep the creative instruction in the prompt. Preserve requested shot ranges, action cues, and dialogue timing, such as “Shot 5 (12–15 seconds).”

When the user requests settings, match them to the task. Use `adaptive` for the output aspect ratio of an extension before the start, after the end, or in both directions. Describe the framing to carry forward in the prompt if needed. For a two-way extension, the output runtime includes the source clip and both additions. When you recommend a longer custom runtime, round the earliest possible end up to a whole second. Picture and sound cues can still use fractional seconds.

| What the user supplied | How to proceed |
| --- | --- |
| Text only, with no request to use assets | Use the text to write filmable actions, camera instructions, or sound. |
| References that are missing or inaccessible | Continue with the stated uses and keep the original references. See [Unavailable assets](#unavailable-assets). |
| Images, video, or audio you can inspect | Check the upload order and actual IDs within each media type. Inspect the people, objects, actions, or sounds in the portions the user wants to use. |
| Assets only, with permission to invent a concept | Choose characters and settings that support one storyline. Set up a beginning, a change, and an ending. Write any new actions as instructions for the finished video. Add dialogue or lyrics only with permission to write them. |
| Assets only, with no creative direction | Ask the question that most affects the prompt, such as “Which parts of the images should the video use?” or “Do you want to create a new video or edit this clip?” |
| A detailed prompt, shot list, or long story | Clear up ambiguities in the existing draft. For a long story, use the specified passage or trailer objective. If the scope is open, choose one storyline with a clear chain of cause and effect. |

Keep track of what the finished video must show, what you can verify in each asset, and which parts of the asset the user wants to use. Follow the user's decisions about character identity, relationships, and the ending. Use filenames, upload order, and sampled frames to identify assets. Confirm speakers, complete actions, and actual cuts using the relevant text, footage, or audio.

### Fill in the creative brief

Identify whether the user wants a new video, an edit to existing footage, or an addition before, after, or between existing clips. Establish who does what, where the sequence starts, and what the audience should see or hear at the end. If a short request already makes this clear, write the prompt directly.

For more involved briefs, cover the following as needed. Fill in unspecified details within the user's creative latitude.

- **Requirements.** Subjects and counts, key actions and outcomes, exact lines, continuous takes, and fixed cut points.
- **Reference roles.** Identify the part of each reference to use, the subject it applies to, and when it takes effect. For edits, identify the source segment. For extensions, identify the source clip and the boundary to extend.
- **Edits and continuity.** For example, “Edit seconds 4–8 of @Video1. Change only the cup in the clerk's hand to muted blue. Keep the people, actions, and sound from the source.”
- **Style and creative latitude.** For example, “Keep the performance understated. Choose the camera work and lighting to suit the scene.” Translate creative preferences into observable performance, framing, or sound.

Ask one focused question if the goal, edit target, or intended use of an asset is unclear and the answer affects the result. Develop details the user has left open.

## 2. Preserve the user's decisions

| Area | What you can refine | What to preserve or confirm |
| --- | --- | --- |
| Story and subjects | Use consistent names. Clarify who acts, toward whom, and who holds each prop. Remove repetition, connect actions, and select the main storyline when authorized. | Preserve identities, counts, objects, relationships, repetitions, sequence, outcomes, and reveal timing. Respect specified silence, pauses, occlusion, failed attempts, and intentional omissions. |
| Written and spoken words | Place the speaker, language, delivery, and cue next to the line. Add pronunciation guidance for numbers, units, or acronyms when allowed. | Preserve exact dialogue, language, lyrics, subtitles, and on-screen text. Keep specified speakers, order, repetitions, vocal delivery, voice quality, pace, stress, pauses, and intonation. If the user requests only a sigh or a breath, specify that sound. |
| References and IDs | Correct an ID when the upload list makes the intended asset unambiguous. State what the asset contributes, who or what it applies to, and when. | Keep the specified ID, purpose, and scope. If an asset tag is itself part of the dialogue, lyrics, or on-screen text, preserve the literal text. |
| Camera and timing | Clarify who the camera follows and where a move begins and ends. Add framing, movement, or a cut when the user leaves those choices open. | Preserve the specified shot count, camera placement and motion, cut points, event timing, and audiovisual sync. Respect choices about what stays off-screen. |
| Performance and look | Show emotion through glances, pauses, or gestures. Add lighting, color, material, framing, or focus cues within the creative brief. | Preserve the requested style, performance intensity, lighting, and shadows. Base new characters, props, plot points, light sources, or constraints on the brief or the user's creative authorization. |
| Editing and extensions | Identify the source segment, change, and details to carry forward. Describe how added footage connects to the source. | Keep the specified source video, edit target and range, degree of change, and extension direction. |

### Reconcile requirements

Check whether the instructions apply to the same subject, attribute, and point in time.

| User request | How to handle it |
| --- | --- |
| “Make the video black and white. Keep the red scarf red in shot 2.” | Use black and white throughout, with the scarf as a color exception in shot 2. |
| “Shoot it as one continuous take, with a hard cut to another location at three seconds.” | Ask whether to keep the continuous take or make the hard cut at three seconds. If the user has already set a priority, resolve the conflicting instruction accordingly. |
| “She holds the cup in her right hand the whole time. At the door, she pushes it open with both hands empty.” | Ask whether she should set the cup down before opening the door or keep it in her right hand and use her left. |
| “Use the cup placement from @Video1. Generate all audio from scratch and keep the original sound from @Video1.” | The action reference is clear. Ask whether to generate all sound or use the source audio. |
| “The video runs for five seconds, and the clerk finishes saying ‘We're open’ at seven seconds.” | Ask whether the line should finish within five seconds or the video should run long enough to keep the seven-second cue. |

Label source and output timestamps in the same prompt when necessary. For example, “At the start of the new video, use the cup placement shown at 7–9 seconds in @Video1.” Specify the sound source separately.

State global rules and local exceptions explicitly. If requirements conflict, make the smallest change consistent with the user's stated priorities. Ask when the priority is unclear and the answer changes dialogue, the outcome, runtime, or asset use. Make sure any offered options fit the runtime, delivery, and camera constraints that still apply. If the line must be read slowly, give it enough time and extend the runtime if needed. Resolve ordinary wording choices directly.

## 3. Choose the task and verify its requirements

Open with what to generate, edit, or extend. Name the role of each video, such as defining an action, serving as the source of an edit, or providing the opening or closing frame for an extension.

| Task | Example opening | What to specify |
| --- | --- | --- |
| Text-to-video or long video | “Show a florist setting up for the day. End as the first customer walks in.” | Establish who does what, where it happens, and what the audience sees at the end. For a long video, make each segment lead into the next. |
| Multiple references | “Create a new video. Use @Image1 for the character's appearance and @Video1 for the movement.” | Assign appearance, wardrobe, props, setting, movement, camera work, or sound to each asset. Treat multiple views of a character as the same person. |
| Pose, action, framing, or motion path | “Use @Video1 only for the way the person by the door hands over the box.” | Map the reference subject to the output subject and identify the relevant segment or poses. Specify the subject's path, the camera's path, and where it points. |
| First and last frames or multiple keyframes | “Start on @Image1, pass through the state in @Image2, and finish on @Image3.” | Give the frame order and the motion between frames. Identify appearance-only references separately. Check continuity of the subjects, poses, and props they hold. |
| Keyframe grid | “Use the four panels of @Image1 as consecutive keyframes.” | Match the position, composition, and shot size in each panel. Add the motion, camera work, and sound between frames as needed. If order is unspecified, read left to right and top to bottom. |
| Storyboards, comics, or documents | “Use @Image1 for story order and rough composition. Use @Image2 for character appearance.” | Follow panel numbering when present. Use the story, shot order, composition, or poses as requested and supply any missing production details. Identify frames that require an exact keyframe match. Follow the source for instructional content and the brief for any labels that should appear on screen. |
| Clay render or whitebox | “Render the whitebox in @Video1 as finished footage. Keep the blocking and camera movement. Use @Image1 for the character's appearance.” | Map placeholder shapes to finished subjects. Specify which actions, staging, camera moves, cuts, or sounds to use. Keep picture and sound instructions for the same reference together. |
| Audio reference or audio-driven generation | “Use the voice in @Audio1 as a reference for the clerk's new lines” or “Play the specified segment of @Audio1 and lip-sync the character to it.” | Identify the audio use, speaker, excerpt, cue, and any lip-sync or movement synchronization. |
| Visual edit | “In seconds 4–8 of @Video1, replace only the cup the clerk sets down on the counter.” | Identify the source segment, target, change, and people, actions, camera work, or sounds to keep. |
| Audio edit | “Edit @Video1. Replace only the voice-over in shot 2.” | Define the sound segment, replacement, lip-sync needs, and picture, dialogue, or other sound to retain. |
| Video extension | “Continue the action after the end of @Video1.” | For a backward extension, lead into the first frame. For a forward extension, pick up from the last frame. For a two-way extension, write the events before and after the source. Check position, facing, props, framing, and sound at each join. |
| Gap filling | “Add a connecting shot between the end of @Video1 and the start of @Video2.” | Order the clips, then specify the states on both sides of each gap and the missing action or change. Assign separate roles to any references for cuts, transitions, or music. |
| Remix | “Keep the character relationships and edit rhythm of @Video1. Give the story a new premise.” | Specify which characters, setting, or camera choices to keep. Give the new story a setup, turn, and ending. |

### Input combinations

HappyWan supports image-only, video-only, and audio-only requests. Add text when the role or scope of a reference needs clarification. Choose the combination that suits the task and the generation interface.

| Input | Common use |
| --- | --- |
| Text | Text-to-video |
| Image | Subjects, clothing, settings, style, composition, keyframes, grids, or source material |
| Audio | Voice quality, dialogue, sound effects, music, or driving picture and lip-sync directly |
| Video | Picture, sound, or audiovisual timing, or source footage for an edit, extension, or gap fill |
| Image and audio | Images define the look. Audio defines the voice, dialogue, or timing. |
| Image and video | Images define the look or setting. Video supplies motion, whitebox blocking, or footage to extend. |
| Video and audio | Video supplies characters or a setting, or serves as the edit source. Audio supplies a voice reference, a recording, or other sound. |
| Image, video, and audio | Assign each media type its own role in a single generation or edit request. |

Use comics and storyboards for event order, product detail pages for product content, setup guides for after-sales videos, and city posters or course materials for promotional or educational videos. Follow the supplied material for facts, steps, and exact wording. Interpret a grid according to its assigned purpose. For strict visual matches, identify the corresponding keyframes and panel order. When the storyboard provides story, shot order, and rough framing, fill in the production details as needed.

## 4. Write the HappyWan prompt

### Choose a concise or four-part structure

For a simple single shot, describe the **subject, setting, and action**. Add references, framing, lighting, color, or sound as needed. Keep the structure of an existing shot list when it is already clear and executable. For multiple characters, shots, assets, or synchronization requirements, use the sections that help control the result.

| Section | What to write | How much detail |
| --- | --- | --- |
| Overview | Summarize the type of video, main event, and mood in one sentence. | Include the ending when specified. |
| Reference assets | Identify what each asset contributes, what it applies to, and in which shots or time ranges. | Put simple references inline. Use a list when several subjects, assets, or uses overlap. |
| Overall direction | Define the setting, characters, visual style, and rules that apply throughout. | Write shared details here. Put changes to camera, lighting, or sound in the affected shot. |
| Shot plan | Describe subjects, actions, camera work, and sound by shot or time range. | Show what changes in each shot and how the next shot picks up. Use separate lines when a shot carries several instructions. |

**Overall direction**

- **Setting and environment.** Give the place, time, weather, layout, and important background details. Use consistent landmarks such as a door, window, or table to orient a character across shots.
- **Subjects.** Define identities, recurring appearance, wardrobe, props, and relationships. Include voices that carry across shots if useful.
- **Visual style.** Set the medium, lighting, palette, materials, compositional principles, and mood. Describe the visible features that create the intended look.
- **Rules for the whole video.** Define the sound, score, and camera approach, along with characters, clothing, props, and layouts that must stay consistent. Pair a requested exclusion with relevant sounds or visuals to retain, such as “No music. Keep the dripping water and footsteps.” If the camera is generally locked off, call out a specific push-in in the relevant shot.

**Shot plan**

- **Subjects.** Identify who or what appears, including relevant positions, facing, gaze, held objects, and starting states.
- **Action.** Give the starting state, trigger, action, and visible result. Specify which actions happen in sequence and which overlap.
- **Camera.** Use shot size, placement, movement, and framing to show the point of the shot. For changes within a shot or between shots, see [Camera language](#camera-language).
- **Sound.** Assign dialogue to speakers and place effects or ambience in the shot. Sync visible speech to audible dialogue and contact sounds to their actions. Describe background sounds that carry throughout under overall direction.

Keep the user's shot intervals, action cues, and speech cues. Use tenths of a second when a cut, point of contact, or sync cue calls for it. When the user gives only a total runtime, lead with shot order and event cues. For a second-by-second plan, reserve enough time for the actions and dialogue before choosing flexible cut points.

### Use reference assets

| Asset | What it can provide |
| --- | --- |
| Image | Individuals or groups, settings, objects, clothing, logos, poses, visual style, materials, composition, typography, story content, or keyframes |
| Video | Action, expressions, motion paths, camera work, pacing, effects, transitions, color, lighting, materials, or typography. Its audio can provide voice quality, dialogue, ambience, sound effects, music, or sync cues. For an edit, extension, or gap fill, specify the affected portion or join. |
| Audio | Voice quality, dialogue, sound effects, or music. Specify whether to take inspiration from the voice, regenerate the same words, or play the recording. |

Use the exact asset tags shown by the generation interface. Tags such as `@Image1`, `@Video1`, and `@Audio1` are illustrative here. If numbering follows upload order, count images, videos, and audio separately. For each reference, state what part to use, the output subject or object it applies to, the attribute it supplies, and the shot or interval where it applies. Write shared uses once and put exceptions in the affected shots.

**Keep asset instructions brief.** Use the reference ID, target, attribute, and scope. Inspect assets to verify the mapping and any necessary details. Add only verifiable details that distinguish the target, resolve an ambiguity, or preserve something the user specified. When an asset supplies action or camera work, name the reference, purpose, and scope. Keep the user's separate instructions for action, camera, cuts, or sound.

If an entire asset serves one purpose, one line is enough. For example, “Use @Image2 as the background throughout” or “Keep the original soundtrack from @Video1.” Include details of the setting, clothing, ambience, score, or timing when they help locate the target, define the edit, or fulfill a user requirement.

#### Inline references

With a few straightforward assets, put the references in the character, setting, or action description. An attribute such as a red dress can serve as a visual identifier. Use the wardrobe specified for the finished video.

> Use @Image1 for the clerk's face and short hair, keeping the small mole at the outer end of her right eyebrow visible across shots. She wears a dark green apron. At the florist's entrance, match the arrangement of the steps and low display rack in @Image2 and retain the wood grain on the door. Leave out the background pedestrians.

#### Reference list

When subjects or reference uses overlap, list one entry per asset. If a shot switches references or changes how one is used, state the change in that shot.

~~~text
[Reference assets]
@Image1 supplies the clerk's face and short hair throughout. Use the wardrobe and background in Overall direction.
@Image2 supplies the layout of the florist's door, steps, and low display rack throughout. Leave out the pedestrians from the image.
@Video1 supplies only the clerk's bending and flower placement on the low display rack in shot 2. Use the appearance, setting, camera work, and sound specified in this prompt.
@Audio1 is a voice reference for the clerk in shot 3. Generate her dialogue using the new line in the shot plan.
~~~

- Keep picture and sound instructions for the same reference video together. If both apply throughout and you reuse the full audio track, one line can cover both. Use adjacent sentences for different ranges. For direct playback, say “Keep the original audio track” or “Play the source audio from this segment.” For voice or rhythm reference, name the feature to draw from. For regenerated dialogue, specify the speaker, words, and voice source. For excerpts or sync cues, specify the source interval and the output interval or trigger.
- Bind front, profile, and back views to the same character and use the character's own left or right when specifying a profile. Map each person in a group image or action video to an output character and keep the mapping through position changes and occlusion. If relative height or build matters, use a side-by-side scale reference. Order pose images explicitly. Specify typography references and exact on-screen words independently. For composition references, describe the subject, position, size, and depth relationships. For a path diagram, give the motion route and the camera's facing direction.
- Correct a tag only when the upload list identifies the intended asset. If an accessible asset lacks the relevant attribute, keep the finished-video requirement. Ask for the specific missing reference if another asset is necessary.

#### Unavailable assets

If an attachment is missing or damaged, or you cannot open an attachment, path, or URL, continue using the brief. Preserve the user's IDs, mappings, targets, purposes, and source intervals. Use filenames, paths, and URLs to identify assets. Describe their contents only when observed directly or supplied by the user.

For prompt-only work, deliver the prompt if the available information is sufficient. Ask about a missing detail if it determines a core picture or sound outcome. If the user also wants to submit a generation job and the interface requires a missing asset, identify that asset outside the prompt.

> If the user says “Use @Image3 for the clerk's appearance and seconds 3–5 of @Video2 for the cup handoff,” keep both instructions when you cannot inspect the files. “Use @Image3 for the clerk's appearance. As she hands the customer the cup, match the movement in @Video2 at 3–5 seconds.”

### Edit picture and sound

Name the source clip, the edit, and the details to preserve. Locate the target object or portion, then state the change. Carry over details already supplied in the brief. “Keep the rest of the source footage” is enough where the intended continuity is clear. Use a paragraph for a single change and group multiple changes by target or time.

#### Locate the edit

| Locator | When to use it | Example |
| --- | --- | --- |
| Time or range | The user gave timestamps. Clarify when a change starts or the interval over which it applies. | “At six seconds, the sign lights up. From seven to ten seconds, change the sign's light to warm yellow.” |
| Shot number | The user refers to numbered shots. Give the shot and the object within it. | “In shot 3, replace the glass on the counter with the cup in @Image1.” |
| Event | An action, entrance, or moment of contact is the clearest cue. Specify before, during, or after. | “As the clerk sets the cup on the counter, replace the menu behind it with @Image2.” |

List multiple changes in source order and give the locator, target, and change for each. When an event repeats, identify the occurrence by count, position, or another user-supplied cue. Label the edit range and any reference excerpt separately. Keep supplied timestamps and shot numbers. An identifiable event can serve as the locator. When edits overlap, verify what each changes and make sure the preservation instructions allow both edits.

#### Reference and preservation instructions

- **Multiple shots or references.** Map the source target to the reference subject or attribute and name the affected shots. Distinguish similar subjects with a brief clue such as position, wardrobe, held object, or action. For example, “Replace the person holding the umbrella by the door with the man in round glasses from @Image1.” Keep the same mapping through cuts, occlusions, or position changes.
- **Full background replacement.** “Replace the background throughout with @Image4” is sufficient when the image supplies the layout and scenery. Give any removals from the source, limits on replacement, or additional changes as separate edit instructions.
- **Full soundtrack retention.** “Keep the original audio track from @Video1” carries over the dialogue, effects, music, and timing. Spell out any excerpts, sync points, or exceptions the user specified.

State shared preservation requirements once. If the brief needs to lock movement, dialogue, what a person is holding, contact, camera work, or lighting, name those details. For example, “Change the wardrobe. Keep the original performance and dialogue.” Assign the video being edited to the source input and match other assets to the upload order and tags. A still can provide appearance or pose. Use text or video for complete motion and pacing.

#### Edit-specific details

| Edit | What to specify |
| --- | --- |
| Character, object, or background | State whether to add, remove, replace, or change one attribute. For a character replacement, specify face, wardrobe, or full look. Keep source wardrobe for an appearance-only edit. State any actions involving props, physical support, or contact that the replacement must carry forward. |
| Expression or action | Identify the source action briefly and state the desired performance or action. Include duration, contact, direction, and transitions where relevant. Use the requested action directly when it is clear. |
| Mixed-media compositing | Give the entry time, element, style, and appearance. Describe position, movement, and occlusion relative to the characters or set, plus any required entrance, exit, or disappearance. A reference image can define the element's look. |
| Visual effects | Give the time range, look, affected subject or area, origin, and whether the effect follows the subject. Use a reference image for the look if supplied. Put sync or fade cues with the effect. |
| Color or style | Define the scope and target grade, filter, or style. State whether to colorize, desaturate to black and white, or transition gradually. Use a style reference as specified. For a local edit, describe what to carry forward elsewhere. For example, “Starting at three seconds, gradually desaturate the background to black and white. Keep the character in color.” |
| Camera | Identify movement, placement and angle, shot size, or lens treatment. For an orbit, name the subject and path. Preserve angles, revolutions, and end framing if given. For a low angle or fisheye look, describe what the viewer sees. If a local camera edit lacks a separate start reference, pick up from the matching source frame. |
| Dialogue, music, or other sound | Identify the speaker or track, time range, and replacement. Write the complete new dialogue for a line change. For a voice-only edit, keep the original words. For on-screen speech, give lip-sync instructions and identify any picture or sound to carry forward. |

- **Sound and subtitles.** Distinguish a fully silent output, music removal, dialogue removal, and a local mute. For a fully silent output, also turn off the output audio track. If the source is confirmed silent, specify the sounds to add. For an edit limited to dialogue or voice quality, carry forward the original subtitles. If subtitles must match the new dialogue, update the matching segment. For other subtitle changes, specify the exact text and scope.
- **Specific corrections.** For denoising or blur reduction, locate the affected segment or region and name the detail to retain. Identify the existing subtitles or music to remove. Put frame rate, resolution, and file format in the generation settings.

### Action, space, camera, and texture

- For a key action, state the initial condition, trigger, who or what makes contact, and the result. Give hand and grip details when relevant. Distinguish an attempt from a completed action. When action and camera instructions mention the same movement, make clear they refer to a single event. Specify each occurrence if the user requests repetition.
- Compare subject position, gaze, facing, and held objects at each cut. Clarify whether left and right refer to the character, frame, or a fixed landmark such as a door or table. Identify when a person is temporarily hidden, exits the frame, or leaves the scene.

#### Camera language

Describe the camera's position and viewing direction, the event in frame, and how the shot presents it. Attach the shot size to its subject and describe the visible effect of framing and depth of field.

> From a low angle in front of and to the girl's right, show her holding an umbrella on a rainy street at night. Rise slowly from a close-up of her hand on the umbrella handle to a close-up of her face. Keep her face on the left of frame, with the neon signs behind her softened into colored bokeh.

| Dimension | Options |
| --- | --- |
| Shot size | Extreme wide shot, wide shot, full shot, medium shot, medium close-up, close-up, extreme close-up. Name what is framed, such as a close-up of the hand or a full shot that includes the person and long table. |
| Angle and view | Overhead, high angle, eye level, low angle, front, three-quarter, profile, rear, character POV, Dutch angle. |
| Camera placement | Low, standard, elevated, or aerial. Give the side of the subject or the nearby landmark if useful. |
| Composition | Centered, rule of thirds, symmetrical, leading lines, or frame within a frame. Identify subject placement and foreground and background relationships as needed. |
| Movement | Push in, pull out, pan, tilt, truck, track, rise, descend, orbit, zoom, roll, or hold a locked-off frame. |
| Depth of field and focus | Use shallow or deep focus. Name the subject that stays sharp and both subjects for a rack focus. |
| Focal length | Ultra-wide, wide, normal, telephoto, or super-telephoto. Keep prescribed focal lengths and describe the intended spatial effect when useful. |
| Cuts | Hard cut, jump cut, cut on action, reaction cut, or eyeline cut. |
| Transitions | Fade in, fade out, dissolve, wipe, page turn, match transition, or occlusion transition. |

- **Opening frame, move, and closing frame.** Identify the start, direction, subject, speed, and end framing. For a truck, the camera moves sideways. For a pan, it pivots. Use a push-in for physical approach and a zoom for a focal length change. Apply any locked-off or restricted-movement requirement to its specified segment.
- **Combined camera moves.** State when moves begin and whether they overlap. For example, “Track beside her in a medium shot as she walks to the window. When she stops to pick up the letter, push in slowly and tilt down to a close-up of her hands and the envelope.” For one continuous take, describe the framing changes in action order and keep the move continuous.
- **Special techniques.** A dolly zoom, bullet time, whip pan, body-mounted camera, handheld move, spiraling rise or descent, or FPV move works best with a description of subject scale, background movement, direction, or shake. With macro, name the detail in focus. With fisheye, say where distortion appears. With tilt-shift, specify which area is sharp. With soft focus, describe the edges of highlights. For slow motion, give the action that starts it and the action that returns to normal speed.

For multiple shots, place shared direction first and write changes shot by shot. Describe the incoming cut or transition at the start of the new shot. A cut on action continues the same movement. An eyeline cut shows what the person is looking at. For a transition based on an obstruction, shape, or action, place the trigger at the end of the outgoing shot and match it in the incoming shot. Check facing, gaze, held objects, and spatial relationships at each cut.

> Shot 1 tracks the girl from the side indoors as she hangs up a sheet. When she shakes it out, the cloth sweeps toward the lens and fills the frame. Shot 2 opens with an occlusion transition. The white cloth clears to frame right, revealing the other end of the drying area. She still holds the same sheet. The camera settles on a close shot of the hand pinching its corner.

#### Lighting, materials, and image treatment

- Describe age, build, identifying features, skin tone, and expression as needed. In close-ups, choose a few details in skin, hair, eyes, or fabric. In medium shots, show clothing and action clearly. In wider shots, show silhouette, pose, and placement. Give specific details, such as fine lines under the eyes. For animals, describe fur, gaze, or visible changes during motion where relevant.
- Describe surroundings, wardrobe, hair and makeup, and props in terms of place, period, layout, materials, and function. Choose objects that fit the time and setting. Specify object color, light sources, and overall color treatment separately. Describe where light falls and where shadows form.
- For soft light, describe shadow edges and which surfaces are lit. For backlight or rim light, describe the silhouette and any foreground obstruction. For Rembrandt lighting, describe the lit and shaded areas of the face. Treat flare, filter softness, and film halation as image effects. Describe glowing objects, illumination, and moving shadows as events within the scene.
- When referencing a work, filmmaker, production design, or camera, identify the quality to borrow, such as palette, composition, lighting, period detail, camera stability, or image texture. Assign separate roles to multiple references. For film, CCD, or DV looks, describe grain, highlights, sharpness, color, and camera movement. When the reference and target style differ, give each its scope. For example, “Use @Image1 for the character's appearance. Render the character and props in 3D against a hand-painted watercolor background.”
- Choose light and color that match the requested mood. Soft daylight and pale furnishings can feel fresh. Warm lamps and wood tones can feel inviting. Muted blue-gray can feel restrained. When mixing warm and cool light, identify what each source illuminates.

#### Choose a visual style

If the brief leaves style open, interpret the creative request as realistic. Describe the scene, subject, and action directly, with lighting, color, and textures that fit. For an edit or extension that carries forward the source look, use that look.

When the user names a style or supplies a style reference, lead with the style and follow with the subject, action, setting, and visible features. Use one to three compatible style terms where helpful. Add one or two visible characteristics and specify which objects or segments each style applies to.

- **Medium and technique.** Select a visual treatment such as hand-painted watercolor, cel-shaded 3D, pixel animation, or stop-motion. Then choose the world and texture to suit it.
- **World and mood.** Define the setting or tone, such as medieval, magical, retro adventure, or gothic romance. Select shapes and colors that suit it.
- **Visible features.** Translate terms such as “cinematic” or “finely textured” into visible instructions such as hard-edged outlines, watercolor bleed, visible felt fibers, or the slight holds between stop-motion poses.

| Direction | Style and visible features |
| --- | --- |
| Anime-inspired game CG | Detailed cel-shaded 3D with hard edges and distinct light and shadow shapes. |
| Traditional hand-drawn animation or anime | Hand-painted cels and gothic romance for a vintage shōjo manga look. Semi-realistic cel shading and a classic TV animation texture for another period anime treatment. |
| Watercolor or traditional Chinese illustration | Watercolor bleed and storybook shapes. Flat color with bold ink contours and stylized figures for a traditional Chinese illustration treatment. |
| Stylized 3D or game rendering | Exaggerated silhouettes and stylized materials for Western cartoon animation. Cinematic lighting and realistic materials where appropriate for Chinese fantasy characters or AAA game rendering. |
| Stop-motion and crafted materials | Visible wool fibers and stepped motion for needle felt. Interlocking blocks with miniature-model photography. |
| Pop art, collage, and oil painting | Flat pop-art color or comic collage in 3D animation. Hard cartoon edges with oil brushwork. Name which elements receive each treatment. |

> Hand-painted watercolor animation. A girl carries a bouquet through an alley after the rain and hops lightly over a puddle. The edges of the tiled wall show a soft watercolor bleed, and the petals hold their warm orange color.

Carry the established style across shots. If a transformation, style change, or effect is requested, specify the trigger, how the change unfolds, and the final look.

#### Performance, action, and pacing

- **Character scenes.** Set out who is involved, what each character wants, and what prompts the reaction. Follow the requested naturalistic, restrained, or heightened performance. Describe both the emotion and its visible intensity. For example, “She's grieving. Her eyes are just wet as she struggles to stay composed.” Choose one or two cues such as gaze, mouth, breathing, or hands and time their onset and release.
- **Action and sports.** Establish the objective, setting, props, and essential beats and outcomes. Summarize routine movement and specify direction, path, speed, range, and response for the key action. Show force through pose changes or the response of props and nearby objects. Continue from the new facing or grip after a turn or a handoff.
- **Multi-beat exchanges.** Follow the requested actions and outcome. Show the feedback from people, props, or the environment at one or two key exchanges and summarize routine beats between them. When the brief leaves room, vary the pace with pauses, reversals, or changes in the environment. Use a longer take to show continuous travel and a short shot to emphasize contact or reaction. For stylized fantasy action, give each key change a trigger, a visible response, and a resulting state.
- **Pacing and framing.** Specify whether an action follows immediately, pauses, repeats, or stops after an event. Use recovery time and pauses to convey urgency, weight, or comic timing. Frame both person and object when their positions matter. To show contact or its result, track, move closer, or cut to a detail. Hold long enough for the result to register.

| What to control | A visible or audible instruction |
| --- | --- |
| Framing and lighting layers | Leave a sliver of window frame in the foreground. Keep the clerk sharp on frame right. Soft window light falls on her cheek and the edge of the wooden table. The streetlights in the distance are out of focus. |
| A restrained emotional turn | After the apology, she looks down at the rim of the cup. She pauses, then looks up to reply. Her voice stays even, with a small intake of breath before the first word. |
| Action feedback and sync | She puts the umbrella in the bucket. It taps softly as the tip hits the bottom. She lets go, the umbrella leans against the rim, and the bucket wobbles briefly before settling. |

### Whitebox, pose, and reference preparation

To generate finished footage from a whitebox preview, map each relevant placeholder to the corresponding output subject, prop, or location. Identify the blocking, camera moves, cuts, and sound the user wants to adopt.

- A low-detail whitebox can provide positions, paths, action order, or camera motion. Simple geometry is usually enough when the relationships are clear. When the reference needs to show limb poses, capture the complete action. A higher-detail whitebox can preserve full geometry. Identify the subjects, set, or regions to re-render and the colors and materials to use. Use separate appearance references if needed. Whitebox stills primarily establish static positions, space, and occlusion. For each relevant shape, specify what it represents and whether to carry its look into the finished video.
- **Decide how to use the whitebox audio.** Listen to verify any music, dialogue, or effects. Reuse the source audio when the user specifies it, within the requested range. If the whitebox supplies only visuals, action, or camera work and the brief is silent about audio, leave audio unspecified in the prompt.
- **Keep instructions for the same whitebox together.** For example, “Keep the action, camera moves, and original audio track from @Video1. Replace the placeholder character with the person in @Image1 and render the footage in a realistic style.” Mention a full soundtrack once. For an excerpt, give the source interval and where it plays in the output. If the sound supplies rhythm, name the matching action. Put any specified new dialogue, music, audio treatment, or silence where it takes effect.
- Keep specified cut points or a continuous-take requirement. If the user wants the whitebox edit as a reference, identify the video and excerpt. Give cut timestamps when you can verify them. When you have only sampled frames, identify the segment whose edit to follow. Distinguish the source cut, where the reference is used in the output, and when the new action occurs.
- Select reference images based on the shots. Use a clear face photo for close-ups. For full-body blocking, include the subject from head to shoes with room around them, shoulders and neck relaxed, feet on the ground, and arms slightly away from the torso. Use a simple background and even, soft light. Add front, profile, or rear views when the shot includes a turn, orbit, or back view. Keep camera distance, clothing, hair, and accessories consistent. Identify profiles using the subject's own left or right. For a multi-view sheet, identify each view and specify that they show the same person.
- For a starting pose such as sitting, reaching, or holding a prop, show weight distribution, hands and feet, gaze, and prop placement. In a movement clip, capture the setup, contact, and completion. Include entrances and landmarks in layout references. Make the relevant surface, logo, or detail readable in object images. Use a clear single-speaker recording for a voice reference when possible. Give planned assets temporary names and replace them with actual IDs after upload.

### Sound, dialogue, and timing

- **State how the sound is used.** Distinguish drawing on a voice, regenerating the same words, and playing the source recording. For example, “Use @Audio1 as the reference for the clerk's voice. She says, ‘We're open.’” If two clips supply voice and performance separately, identify which clip sets the voice and which sets tone, emotion, or pace next to the dialogue. Add audible features such as clarity or a low register when you can verify them. For source playback, give the excerpt and its position in the output. Give each spoken excerpt enough time to play in full. Match lip movement to the words or recording heard in the finished video. Confirm words and timestamps before syncing action to specific words in a recording.
- **Identify the source of each sound.** Specify on-screen speech, voice-over, inner monologue, singing, foley, music, or silent mouthing. For simultaneous voice, effects, or music, give the source of each, when it enters, and when it dips or ends. For multiple languages or dialects, give each speaker's exact line, language or accent, tone, and pauses. Treat subtitles and on-screen text separately and specify their content and placement.
- **Estimate the time each line needs.** Identify the speaker, exact words, cue, and required ending. Count what is actually spoken, including how numbers and abbreviations are pronounced. For main dialogue in Chinese delivered at an ordinary pace, start at roughly 4.5 characters per second. Use about six characters per second only for short, ordinary supporting lines with no specified delivery. Allow extra time for a slow read, breaths, mid-line pauses, and sustained endings. For source audio, use the recording's duration at its original speed. The HappyWan Cookbook recommends screening for a maximum of 10 Chinese characters or five English words per second of active speech. Use that ceiling to flag dense passages and size the actual window to the requested pace, pauses, and performance.
- **Write the exact line once per utterance.** Keep deliberate repetitions. Put pace, stress, pauses, intonation, and cues to act on specific words outside the dialogue quotation. For example, “Stress the word wake” or “Let her voice rise slightly on the last word.”
- **Reserve speech time before placing flexible cuts.** Subtract actions, silence, or pauses that must finish before speech or start after it. If the user asks a character to close their eyes, inhale deeply, and then speak slowly, make room for the inhale, slow delivery, and any specified ending. Let concurrent actions overlap as intended. If time is tight, trim flexible lead-in or move an unspecified cut and check adjacent lines again. When only the order is fixed, use event cues. If exact words, delivery, and fixed timing still conflict, explain the trade-off and ask the user to choose.
- **Check the music duration.** When a reference or recreated score plays throughout, match the video runtime to the duration of the music used. When the user requests an excerpt, check the length of the selected portion. If both durations are known and differ, flag the mismatch outside the prompt.
- **Label source and output times.** In “Use the action at 3–5 seconds in @Video1 at the opening of the new video,” the timestamps refer to the source. Label output cuts, speech cues, and actions separately. If the user leaves the total runtime open, use sequence, durations, or concurrent events while keeping any specified timestamps.

### Specify exclusions and exceptions

Give exclusions their intended scope, such as the entire video, a single shot, a subject, or a particular sound. Preserve exceptions. The user may exclude dialogue subtitles, music, camera movement, cuts, slow motion, generated watermarks or logos, singing, narration, or inner monologue. Name what to keep where it matters, such as “No dialogue in this shot. Keep the door closing and the wind” or “No dialogue subtitles. Keep the lettering on the sign.” Apply “no dialogue” to dialogue and “no subtitles” to subtitles. Leave unspecified categories open.

### Generation settings and media limits

Put total runtime, aspect ratio, resolution, output format, audio-track controls, and return of the last frame in the fields supplied by the generation interface. Write creative directions such as dialogue, score, temporary silence, lip-sync, and slow motion in the relevant shots. Verify that the last action and line fit the configured runtime and that the framing works at the selected aspect ratio. Check for required sounds before disabling the audio track.

#### Settings by task

These settings reflect the HappyWan multimodal reference documentation. Use the fields and limits of the interface you submit through.

| Task or field | Setting |
| --- | --- |
| Standard generation | Use a whole number from 2 to 45 seconds for a custom duration, or `-1` for automatic duration. Available aspect ratios are 16:9, 4:3, 1:1, 3:4, 9:16, and 21:9. Use `adaptive` for automatic aspect ratio. |
| Video editing | Use `-1` for duration and `adaptive` for aspect ratio. The documentation allows the output to be up to 0.2 seconds shorter than the source. |
| Video extension | Use `adaptive` for aspect ratio. Describe the join and direction in the prompt. A one-way extension outputs the added segment. A two-way extension outputs the source clip with both additions. |
| Whitebox or audio-driven generation | Use automatic duration (`-1`) by default. |
| First and last frames, multiple keyframes, or storyboard grids | Prefer `adaptive` for aspect ratio. When reference frames have different ratios, use the first file as the primary reference. |
| Output media | Select 480p, 720p, or 1080p. Video output is 24 fps. MP4 is the default and MOV is available. The audio track is enabled by default and can be turned off. Request the last frame when needed. |

For an edit or extension, use the source ratio to understand its composition and use the settings above for the output. If the user needs a usable setting to resolve a timing conflict, give both the earliest finish on the timeline and the shortest valid custom runtime. For example, sound that ends at 10.9 seconds needs a custom runtime of at least 11 seconds.

Flag a mismatch between settings and shots, dialogue, or other required content outside the prompt. Follow the user's stated priorities. Ask when a trade-off affects the creative goal and its priority is unclear. If interface specifications are unavailable, preserve the user's intended settings and write the prompt from the known reference roles and events.

#### Reference media preflight

HappyWan's multimodal reference mode accepts images, videos, and audio separately or together, up to 70 assets total. Gap filling across multiple clips supports up to 10 videos. Additional camera or transition references count toward the same video limit. Use the actual interface's limits when available. Verify counts, durations, and formats from the upload list, file information, or user input. Continue drafting from confirmed information when media properties are unknown.

| Input | Limits in multimodal reference mode |
| --- | --- |
| Text | Up to 25,000 characters. Each Chinese character, letter, and symbol counts as one character. Text is optional when other media is supplied. |
| Images | Up to 50 images. Each dimension must be 240–8,000 px, the long side can be at most eight times the short side, and each file can be up to 30 MB. JPEG, JPG, PNG, BMP, WebP, HEIC, HEIF, TIFF, or GIF. When using a GIF as the first or last frame, the first frame of the GIF is used. |
| Video | Up to 10 clips, 2–45 seconds each and 45 seconds total. Each dimension must be 240–4,096 px, and the long side can be at most eight times the short side. Use 24–60 fps, measured as the average for variable frame rate. MP4 or MOV, up to 200 MB per clip. |
| Audio | Up to 10 clips, 2–45 seconds each and 45 seconds total. WAV or MP3, up to 15 MB per clip. |

When valid assets have several uses, assign each to its target, attribute, and shot. Group multiple views of the same character. State across-shot changes in the relevant shots. Check the asset count against the interface limit.

When the assets exceed a limit, first look for redundant or optional material. Prioritize required assets, source footage for edits or extensions, essential character and prop references, keyframes, key actions, and synchronized audio. If the changes are clear, reference the retained assets in the prompt and add a **Media note** outside it naming the exceeded limit and the file or segment to adjust. If uploads are reordered or trimmed, remap the IDs and time ranges before submission.

When required assets cannot fit together, preserve the known mappings and use the Media note to describe the decision needed before submission. If the text exceeds the length limit, remove repeated instructions first and preserve exact dialogue, reference roles, and hard requirements. Submit inputs that fit the interface limits.

## 5. Review and deliver

1. **Creative brief.** Check characters, objects, places, event sequence and counts, outcomes, exact text, and global rules and exceptions.
2. **Assets.** Verify IDs, targets, excerpts, and continuity across shots. In an edit, check that each descriptive detail beside an asset reference identifies the target, defines the edit, or carries a user requirement. Preserve specified references to unavailable media. Put verified input-limit issues and adjustments in a Media note outside the prompt.
3. **Overall direction and shots.** State shared rules once and put local changes where they occur. At each cut, check gaze, facing, position, held objects, movement, sound, and light. Distinguish events within shots from actual cuts.
4. **Sound and timing.** Check speakers, exact words, language, repetition, cues, delivery, and audiovisual sync line by line. Allow time for actions and pauses around speech. Keep proposed timings distinct from user-specified ones. Verify the scope of voice references, generated dialogue, source recordings, ambience, and silence. Match a full-length reference score to the output runtime.
5. **Scope and settings.** Check the opening and closing frames, whitebox cuts, edit ranges, extension direction, and missing events between clips. List full-track audio with its source video and verify its range and exceptions. Keep the total runtime and aspect ratio in the settings. Preserve shot ranges, action times, and speech cues in the prompt.

By default, deliver one prompt ready to submit to HappyWan. Write in the user's language and preserve the original dialogue and on-screen text. Use shot numbers, times, or reference headings where they aid readability. Ask for clarification only when an unresolved conflict affects the core result. Put any requested settings or media plan outside the prompt so the prompt contains only generation instructions.

### End-to-end example

**User request**

> Write a two-shot prompt for a 10-second, 9:16 video. After the rain stops, a florist puts a wooden sign reading “OPEN” outside. She lets go once it is steady, then looks up and says, “We're open for the day.” Use @Image1 for the florist's appearance, @Image2 for the storefront, @Video1 for the way she releases the sign, and @Audio1 for her voice. Keep the sound of water dripping from the eaves. No music or dialogue subtitles.

**Generation settings** — 10 seconds, 9:16.

**Prompt**

~~~text
[Overview]
After the rain, a florist puts her sign outside and looks up to announce that the shop is open.

[Reference assets]
Use @Image1 for the florist's appearance and @Image2 for the storefront. Match the way she releases the sign in @Video1. Use @Audio1 as the reference for her voice.

[Overall direction]
Outside a flower shop after the rain. Soft daylight falls on the wet pavement, and water drips from the eaves. The wooden sign reads “OPEN”. No music or dialogue subtitles.

[Shot plan]
Shot 1. In a medium shot, the florist sets the wooden sign outside with the lettering facing the street. Once it is steady, she lets go. Water continues to drip from the eaves.

Shot 2. As she draws her hand back, cut to a medium close-up. The sign stays where she placed it. She looks up and says, “We're open for the day.” Keep the sound of the dripping water through the end of the line.
~~~
