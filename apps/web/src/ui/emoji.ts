/** Emoji for the editor's picker: a character and the words that find it. */
const list = (text: string) =>
  text
    .trim()
    .split('\n')
    .map((line) => {
      const at = line.trim().indexOf(' ')
      return [line.trim().slice(0, at), line.trim().slice(at + 1)] as const
    })

export const EMOJI: { group: string; items: (readonly [string, string])[] }[] =
  [
    {
      group: 'Smileys',
      items: list(`
😀 grinning happy smile
😃 big smile happy
😄 laughing eyes happy
😁 beaming grin
😅 sweat smile relief
😂 tears of joy laugh
🙂 slight smile
😉 wink
😊 blush smile
😇 halo angel
🥰 hearts love
😍 heart eyes love
🤩 star struck wow
😋 yum tasty
😎 cool sunglasses
🤓 nerd glasses
🤔 thinking hmm
🤨 raised eyebrow
😐 neutral
😶 no mouth quiet
🙄 eye roll
😬 grimace awkward
😌 relieved calm
😴 sleeping tired
🤒 sick thermometer
🤯 mind blown
🥳 party celebrate
😕 confused
😟 worried
😮 surprised open mouth
😳 flushed embarrassed
🥺 pleading please
😢 crying sad
😭 sobbing sad
😤 huffing frustrated
😡 angry
😱 scream shocked
🤗 hug
🤫 shush quiet
🫠 melting`),
    },
    {
      group: 'People',
      items: list(`
👍 thumbs up yes good
👎 thumbs down no bad
👌 ok perfect
✌️ victory peace
🤞 fingers crossed luck
🤝 handshake deal agree
👏 clap applause bravo
🙌 raised hands hooray
🙏 thanks please folded hands
💪 strong muscle
👋 wave hello hi bye
✋ raised hand stop
👉 point right
👈 point left
👆 point up
👇 point down
✍️ writing hand
👀 eyes look
🧠 brain idea
🤷 shrug
🤦 facepalm
🙋 raising hand question
👥 people team
🧑‍💻 developer computer`),
    },
    {
      group: 'Hearts & symbols',
      items: list(`
❤️ red heart love
🧡 orange heart
💛 yellow heart
💚 green heart
💙 blue heart
💜 purple heart
🖤 black heart
🤍 white heart
💔 broken heart
✨ sparkles new
⭐ star
🔥 fire hot
💯 hundred perfect
✅ check done yes
☑️ checkbox tick
❌ cross no wrong
❗ exclamation important
❓ question
⚠️ warning
🚫 not allowed
➡️ arrow right
⬅️ arrow left
⬆️ arrow up
⬇️ arrow down
🔴 red circle
🟠 orange circle
🟡 yellow circle
🟢 green circle
🔵 blue circle
💤 zzz sleep
💬 speech comment chat
💡 idea light bulb`),
    },
    {
      group: 'Work',
      items: list(`
📧 email mail
📨 incoming mail
📎 paperclip attachment
📌 pin
📍 location place
📅 calendar date
⏰ alarm clock time
⏳ hourglass waiting
📈 chart up growth
📉 chart down
📊 bar chart data
📝 memo note
📄 page document
📁 folder
📦 package box ship
🔗 link
🔒 lock secure
🔑 key
🔧 wrench fix
⚙️ gear settings
🛠️ tools build
💻 laptop computer
📱 phone mobile
🖨️ printer
💼 briefcase business
🏢 office building
💰 money
💳 credit card payment
🧾 receipt invoice
🎯 target goal
🚀 rocket launch ship
🏆 trophy win
🎉 party popper congratulations
🎁 gift present
🔔 bell notification
🔍 search magnifying glass`),
    },
    {
      group: 'Life & places',
      items: list(`
☀️ sun sunny
🌤️ partly cloudy
🌧️ rain
❄️ snow cold winter
🌈 rainbow
🌙 moon night
🌱 seedling plant grow
🌳 tree
🌸 blossom flower
🌹 rose flower
🐶 dog
🐱 cat
🦄 unicorn
🐝 bee
☕ coffee
🍵 tea
🍕 pizza
🍔 burger
🥗 salad
🍎 apple
🎂 birthday cake
🍾 champagne celebrate
🍻 beers cheers
🍷 wine
✈️ plane travel flight
🚗 car
🚆 train
🚲 bicycle
🏠 home house
🏖️ beach holiday
⛰️ mountain
🌍 world earth globe
🎵 music note
🎬 film movie
📷 camera photo
⚽ football soccer
🏀 basketball
🎮 game`),
    },
  ]
